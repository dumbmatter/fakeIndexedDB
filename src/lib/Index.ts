import FDBRecord from "../FDBRecord.js";
import { ConstraintError } from "./errors.js";
import extractKey from "./extractKey.js";
import RecordStore from "./RecordStore.js";
import valueToKey from "./valueToKey.js";
import type ObjectStore from "./ObjectStore.js";
import type {
    FDBCursorDirection,
    Key,
    KeyPath,
    Record,
    Value,
} from "./types.js";
import type FDBTransaction from "../FDBTransaction.js";
import type FDBKeyRange from "../FDBKeyRange.js";

// http://www.w3.org/TR/2015/REC-IndexedDB-20150108/#dfn-index
class Index {
    public deleted = false;
    // Initialized should be used to decide whether to throw an error or abort the versionchange transaction when there is a
    // constraint
    public initialized = false;
    public readonly rawObjectStore: ObjectStore;
    public readonly records;
    public name: string;
    public readonly keyPath: KeyPath;
    public multiEntry: boolean;
    public unique: boolean;

    constructor(
        rawObjectStore: ObjectStore,
        name: string,
        keyPath: KeyPath,
        multiEntry: boolean,
        unique: boolean,
    ) {
        this.rawObjectStore = rawObjectStore;

        this.name = name;
        this.keyPath = keyPath;
        this.multiEntry = multiEntry;
        this.unique = unique;
        this.records = new RecordStore(unique);
    }

    // http://www.w3.org/TR/2015/REC-IndexedDB-20150108/#dfn-steps-for-retrieving-a-value-from-an-index
    public getKey(key: FDBKeyRange | Key) {
        const record = this.records.get(key);

        return record !== undefined ? structuredClone(record.value) : undefined;
    }

    // http://w3c.github.io/IndexedDB/#retrieve-multiple-referenced-values-from-an-index
    public getAllKeys(
        range: FDBKeyRange,
        count?: number,
        direction?: FDBCursorDirection,
    ) {
        if (count === undefined || count === 0) {
            count = Infinity;
        }

        const records = [];
        for (const record of this.records.values(range, direction)) {
            records.push(structuredClone(record.value));
            if (records.length >= count) {
                break;
            }
        }

        return records;
    }

    // http://www.w3.org/TR/2015/REC-IndexedDB-20150108/#index-referenced-value-retrieval-operation
    public getValue(key: FDBKeyRange | Key) {
        const record = this.records.get(key);

        return record !== undefined
            ? this.rawObjectStore.getValue(record.value)
            : undefined;
    }

    // http://w3c.github.io/IndexedDB/#retrieve-multiple-referenced-values-from-an-index
    public getAllValues(
        range: FDBKeyRange,
        count?: number,
        direction?: FDBCursorDirection,
    ) {
        if (count === undefined || count === 0) {
            count = Infinity;
        }

        const records = [];
        for (const record of this.records.values(range, direction)) {
            records.push(this.rawObjectStore.getValue(record.value));
            if (records.length >= count) {
                break;
            }
        }

        return records;
    }

    // https://www.w3.org/TR/IndexedDB/#dom-idbindex-getallrecords
    public getAllRecords(
        range: FDBKeyRange,
        count?: number,
        direction?: FDBCursorDirection,
    ) {
        if (count === undefined || count === 0) {
            count = Infinity;
        }

        const records = [];
        for (const record of this.records.values(range, direction)) {
            records.push(
                new FDBRecord(
                    structuredClone(record.key),
                    structuredClone(this.rawObjectStore.getKey(record.value)),
                    this.rawObjectStore.getValue(record.value),
                ),
            );
            if (records.length >= count) {
                break;
            }
        }

        return records;
    }

    // The index key that an object store record with this value is stored under, or undefined if the value does not
    // belong in this index. For a multiEntry index given an array, this is the array of individual index keys (invalid
    // and duplicate elements removed). Shared by storeRecord and deleteRecord so that deletion finds exactly what
    // insertion stored.
    private getIndexKey(value: Value): Key | undefined {
        let indexKey;
        try {
            indexKey = extractKey(this.keyPath, value).key;
        } catch (err) {
            if (err.name === "DataError") {
                // Invalid key is not an actual error, just means we do not store an entry in this index
                return;
            }

            throw err;
        }

        if (!this.multiEntry || !Array.isArray(indexKey)) {
            try {
                // "Convert a value to a key": a single key path returns the
                // value as-is (e.g. a typed array), so store the converted
                // key, not the raw value.
                return valueToKey(indexKey);
            } catch (e) {
                return;
            }
        }

        // remove any elements from index key that are not valid keys and remove any duplicate elements from index
        // key such that only one instance of the duplicate value remains.
        const keep = [];
        for (const part of indexKey) {
            if (keep.indexOf(part) < 0) {
                try {
                    keep.push(valueToKey(part));
                } catch (err) {
                    /* Do nothing */
                }
            }
        }
        return keep;
    }

    // http://www.w3.org/TR/2015/REC-IndexedDB-20150108/#dfn-steps-for-storing-a-record-into-an-object-store (step 7)
    public storeRecord(newRecord: Record) {
        const indexKey = this.getIndexKey(newRecord.value);
        if (indexKey === undefined) {
            return;
        }

        if (!this.multiEntry || !Array.isArray(indexKey)) {
            if (this.unique) {
                const existingRecord = this.records.get(indexKey);
                if (existingRecord) {
                    throw new ConstraintError();
                }
            }

            this.records.put({
                key: indexKey,
                value: newRecord.key,
            });
        } else {
            if (this.unique) {
                for (const individualIndexKey of indexKey) {
                    const existingRecord = this.records.get(individualIndexKey);
                    if (existingRecord) {
                        throw new ConstraintError();
                    }
                }
            }

            for (const individualIndexKey of indexKey) {
                this.records.put({
                    key: individualIndexKey,
                    value: newRecord.key,
                });
            }
        }
    }

    // Remove the index records that storeRecord created for this object store record. Looking them up by index key is
    // O(log n) per index record, where scanning the whole index for records pointing at this primary key is O(n).
    public deleteRecord(record: Record) {
        const indexKey = this.getIndexKey(record.value);
        if (indexKey === undefined) {
            return;
        }

        if (!this.multiEntry || !Array.isArray(indexKey)) {
            this.records.deleteByKeyAndValue(indexKey, record.key);
        } else {
            for (const individualIndexKey of indexKey) {
                this.records.deleteByKeyAndValue(
                    individualIndexKey,
                    record.key,
                );
            }
        }
    }

    public initialize(transaction: FDBTransaction) {
        if (this.initialized) {
            throw new Error("Index already initialized");
        }

        transaction._execRequestAsync({
            operation: () => {
                try {
                    // Create index based on current value of objectstore
                    for (const record of this.rawObjectStore.records.values()) {
                        this.storeRecord(record);
                    }

                    this.initialized = true;
                } catch (err) {
                    // console.error(err);
                    transaction._abort(err.name);
                }
            },
            source: null,
        });
    }

    public count(range: FDBKeyRange) {
        let count = 0;

        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        for (const record of this.records.values(range)) {
            count += 1;
        }

        return count;
    }
}

export default Index;
