import FDBObjectStore from "./FDBObjectStore.js";
import FDBRequest from "./FDBRequest.js";
import {
    AbortError,
    InvalidStateError,
    NotFoundError,
    TransactionInactiveError,
} from "./lib/errors.js";
import FakeDOMStringList from "./lib/FakeDOMStringList.js";
import FakeEvent from "./lib/FakeEvent.js";
import FakeEventTarget from "./lib/FakeEventTarget.js";
import { queueTask } from "./lib/scheduling.js";
import type FDBDatabase from "./FDBDatabase.js";
import type {
    EventCallback,
    FDBTransactionDurability,
    RequestObj,
    RollbackLog,
    TransactionMode,
} from "./lib/types.js";
import type FDBOpenDBRequest from "./FDBOpenDBRequest.js";
import type ObjectStore from "./lib/ObjectStore.js";
import type Index from "./lib/Index.js";

const prioritizedListenerTypes = ["error", "abort", "complete"] as const;
export type PrioritizedListenerType = (typeof prioritizedListenerTypes)[number];

// http://www.w3.org/TR/2015/REC-IndexedDB-20150108/#transaction
class FDBTransaction extends FakeEventTarget {
    public _state: "active" | "inactive" | "committing" | "finished" = "active";
    public _started = false;
    public _rollbackLog: RollbackLog = [];
    public _objectStoresCache: Map<string, FDBObjectStore> = new Map();
    public _openRequest: FDBOpenDBRequest | null = null;

    public objectStoreNames: FakeDOMStringList;
    public mode: TransactionMode;
    public durability: FDBTransactionDurability;
    public db: FDBDatabase;
    public error: Error | null = null;
    public onabort: EventCallback | null = null;
    public oncomplete: EventCallback | null = null;
    public onerror: EventCallback | null = null;

    public _prioritizedListeners = new Map<
        PrioritizedListenerType,
        () => void
    >();
    public _scope: Set<string>;
    private _requests: {
        operation: () => void;
        request: FDBRequest;
    }[] = [];
    // Index of the next request to process in _requests. Taking requests by
    // index (instead of Array#shift, which is O(n)) keeps a transaction with
    // many queued requests linear instead of quadratic.
    private _requestsHead = 0;

    public _createdIndexes = new Set<Index>();
    public _createdObjectStores = new Set<ObjectStore>();

    constructor(
        storeNames: string[],
        mode: TransactionMode,
        durability: FDBTransactionDurability,
        db: FDBDatabase,
    ) {
        super();

        this._scope = new Set(storeNames);
        this.mode = mode;
        this.durability = durability;
        this.db = db;
        this.objectStoreNames = new FakeDOMStringList(
            ...Array.from(this._scope).sort(),
        );

        for (const type of prioritizedListenerTypes) {
            // Attach prioritized (internal) listeners before any external listeners are attached.
            // This ensures that these listeners run with the same timing regardless of whether
            // the user uses `on*` or `addEventListener` for event listeners.
            this.addEventListener(type, () => {
                this._prioritizedListeners.get(type)?.();
            });
        }
    }

    // https://w3c.github.io/IndexedDB/#abort-transaction
    public _abort(errName: string | null) {
        for (const f of this._rollbackLog.reverse()) {
            f();
        }

        if (errName !== null) {
            const e = new DOMException(undefined, errName);
            this.error = e;
        }

        // Should this directly remove from _requests?
        for (let i = this._requestsHead; i < this._requests.length; i++) {
            const { request } = this._requests[i];
            if (request.readyState !== "done") {
                request.readyState = "done"; // This will cancel execution of this request's operation
                if (request.source) {
                    // https://w3c.github.io/IndexedDB/#ref-for-list-iterate%E2%91%A2
                    // For each request of transaction’s request list, abort the steps to asynchronously
                    // execute a request for request, set request’s processed flag to true, and queue a
                    // database task to run these steps:
                    queueTask(() => {
                        // Set request’s result to undefined.
                        request.result = undefined;
                        // Set request’s error to a newly created "AbortError" DOMException.
                        request.error = new AbortError();

                        // Fire an event named error at request with its bubbles and cancelable attributes initialized
                        // to true.
                        const event = new FakeEvent("error", {
                            bubbles: true,
                            cancelable: true,
                        });
                        event.eventPath = [this.db, this];
                        try {
                            request.dispatchEvent(event);
                        } catch (_err) {
                            if (this._state === "active") {
                                this._abort("AbortError");
                            }
                        }
                    });
                }
            }
        }

        // Queue a database task to run these steps:
        queueTask(() => {
            // If transaction is an upgrade transaction, then set transaction’s connection’s associated database’s
            // upgrade transaction to null.
            // (i.e. remove it from the list of `db.connections`)
            const isUpgradeTransaction = this.mode === "versionchange";
            if (isUpgradeTransaction) {
                this.db._rawDatabase.connections =
                    this.db._rawDatabase.connections.filter(
                        (connection) =>
                            !connection._rawDatabase.transactions.includes(
                                this,
                            ),
                    );
            }
            // Fire an event named abort at transaction with its bubbles attribute initialized to true.
            const event = new FakeEvent("abort", {
                bubbles: true,
                cancelable: false,
            });
            event.eventPath = [this.db];
            this.dispatchEvent(event);

            // If transaction is an upgrade transaction, then:
            if (isUpgradeTransaction) {
                // Let request be the open request associated with transaction.
                const request = this._openRequest!;
                // Set request’s transaction to null.
                request.transaction = null;
                // Set request’s result to undefined.
                request.result = undefined;
            }
        });

        this._markFinished();
    }

    public abort() {
        if (this._state === "committing" || this._state === "finished") {
            throw new InvalidStateError();
        }
        this._state = "active";

        this._abort(null);
    }

    // http://w3c.github.io/IndexedDB/#dom-idbtransaction-objectstore
    public objectStore(name: string) {
        if (this._state !== "active") {
            throw new InvalidStateError();
        }

        const objectStore = this._objectStoresCache.get(name);
        if (objectStore !== undefined) {
            return objectStore;
        }

        const rawObjectStore = this.db._rawDatabase.rawObjectStores.get(name);
        if (!this._scope.has(name) || rawObjectStore === undefined) {
            throw new NotFoundError();
        }

        const objectStore2 = new FDBObjectStore(this, rawObjectStore);
        this._objectStoresCache.set(name, objectStore2);

        return objectStore2;
    }

    // http://www.w3.org/TR/2015/REC-IndexedDB-20150108/#dfn-steps-for-asynchronously-executing-a-request
    public _execRequestAsync(obj: RequestObj) {
        const source = obj.source;
        const operation = obj.operation;
        let request = Object.hasOwn(obj, "request") ? obj.request : null;

        if (this._state !== "active") {
            throw new TransactionInactiveError();
        }

        // Request should only be passed for cursors
        if (!request) {
            if (!source) {
                // Special requests like indexes that just need to run some code
                request = new FDBRequest();
            } else {
                request = new FDBRequest();
                request.source = source;
                request.transaction = (source as any).transaction;
            }
        }

        this._requests.push({
            operation,
            request,
        });

        return request;
    }

    public _start() {
        this._started = true;

        // Remove from request queue - cursor ones will be added back if necessary by cursor.continue and such
        let operation;
        let request;
        while (this._requestsHead < this._requests.length) {
            const r = this._requests[this._requestsHead];
            this._requestsHead += 1;

            // This should only be false if transaction was aborted
            if (r && r.request.readyState !== "done") {
                request = r.request;
                operation = r.operation;
                break;
            }
        }

        // Drop the processed requests once they make up most of the queue, so the
        // array does not grow without bound (amortized O(1) per request).
        if (
            this._requestsHead > 1024 &&
            this._requestsHead * 2 >= this._requests.length
        ) {
            this._requests.splice(0, this._requestsHead);
            this._requestsHead = 0;
        }

        if (request && operation) {
            if (!request.source) {
                // Special requests like indexes that just need to run some code, with error handling already built into
                // operation
                operation();
            } else {
                let defaultAction;
                let event;
                try {
                    const result = operation();
                    request.readyState = "done";
                    request.result = result;
                    request.error = undefined;

                    // http://www.w3.org/TR/2015/REC-IndexedDB-20150108/#dfn-fire-a-success-event
                    if (this._state === "inactive") {
                        this._state = "active";
                    }
                    event = new FakeEvent("success", {
                        bubbles: false,
                        cancelable: false,
                    });
                } catch (err) {
                    request.readyState = "done";
                    request.result = undefined;
                    request.error = err;

                    // http://www.w3.org/TR/2015/REC-IndexedDB-20150108/#dfn-fire-an-error-event
                    if (this._state === "inactive") {
                        this._state = "active";
                    }
                    event = new FakeEvent("error", {
                        bubbles: true,
                        cancelable: true,
                    });

                    defaultAction = this._abort.bind(this, err.name);
                }

                try {
                    event.eventPath = [this.db, this];
                    request.dispatchEvent(event);
                } catch (_err) {
                    if (this._state === "active") {
                        this._abort("AbortError");
                        defaultAction = undefined; // do not abort again
                    }
                }

                // Default action of event
                if (!event.canceled) {
                    if (defaultAction) {
                        defaultAction();
                    }
                }
            }

            // Give it another chance for new handlers to be set before finishing
            queueTask(this._start.bind(this));
            return;
        }

        // Check if transaction complete event needs to be fired
        if (this._state !== "finished") {
            // Either aborted or committed already
            this._markFinished();

            if (!this.error) {
                const event = new FakeEvent("complete");
                this.dispatchEvent(event);
            }
        }
    }

    private _markFinished() {
        this._state = "finished";

        // Remove from the list of transactions attached to the linked database to avoid
        // indefinite memory bloat (issue #170)
        // Note we do this in a macrotask since other consumers immediately check if it's in the array
        queueTask(() => {
            const { transactions } = this.db._rawDatabase;
            const idx = transactions.indexOf(this);
            if (idx !== -1) {
                transactions.splice(idx, 1);
            }
            // Note: it's possible to hit this twice in the same aborted transaction
            // due to an abort inside an `onerror` (issue #173). In that case we hit:
            //   1. once due to the user's `abort()`
            //   2. once again due to the `if (!event.canceled)` above
            // So we can just ignore the fact that the transaction was already removed
        });
    }

    public commit() {
        if (this._state !== "active") {
            throw new InvalidStateError();
        }

        this._state = "committing";
    }

    get [Symbol.toStringTag]() {
        return "IDBTransaction";
    }
}

export default FDBTransaction;
