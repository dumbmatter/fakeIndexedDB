import FDBKeyRange from "../FDBKeyRange.js";
import { cmpKeys } from "./cmp.js";
import { ConstraintError } from "./errors.js";
import type { Record } from "./types.js";

// what fraction of the total number of nodes are allowed to be deleted tombstones?
const MAX_TOMBSTONE_FACTOR = 2 / 3;

const EVERYTHING_KEY_RANGE = new FDBKeyRange(
    undefined,
    undefined,
    false,
    false,
);

interface Node {
    record: Record;
    left: Node | undefined;
    right: Node | undefined;
    parent: Node | undefined;
    // deleted marker (tombstone)
    deleted: boolean;
    // black (false) or red (true)
    red: boolean;
}

type Comparator = (record: Record) => number;

/**
 * Simple red-black binary tree with some aspects of a scapegoat tree. The main goal here is simplicity of
 * implementation, tailored to the needs of IndexedDB.
 *
 * Basically this implements a [red-black tree][1] for insertions, but uses the much simpler [scapegoat tree][2]
 * strategy for deletions. Deletions are a simple matter of rebuilding the tree from scratch if more than 2/3 of the
 * tree is full of deleted (tombstone) markers.
 *
 * [1]: https://en.wikipedia.org/wiki/Red%E2%80%93black_tree
 * [2]: https://en.wikipedia.org/wiki/Scapegoat_tree
 */
export default class BinarySearchTree {
    private _root: Node | undefined;
    private readonly _keysAreUnique: boolean;
    private _numTombstones = 0;
    private _numNodes = 0;

    /**
     *
     * @param keysAreUnique - whether keys can be unique, and thus whether we cn skip checking `record.value` when
     * comparing. This is basically used to distinguish ObjectStores (where the value is the entire object, not used
     * as a key) from non-unique Indexes (where both the key and the value are meaningful keys used for sorting)
     */
    constructor(keysAreUnique?: boolean) {
        this._keysAreUnique = !!keysAreUnique;
    }

    size(): number {
        return this._numNodes - this._numTombstones;
    }

    get(record: Record): Record | undefined {
        return this._getByComparator(this._root, (otherRecord) =>
            this._compare(record, otherRecord),
        );
    }

    contains(record: Record): boolean {
        return !!this.get(record);
    }

    private _compare(a: Record, b: Record): number {
        const keyComparison = cmpKeys(a.key, b.key);
        if (keyComparison !== 0) {
            return keyComparison;
        }
        // if keys are unique, then we can (and must) avoid comparing the values, since they may be non-comparable
        // (e.g. in the case of an ObjectStore, they are record objects)
        return this._keysAreUnique ? 0 : cmpKeys(a.value, b.value);
    }

    private _getByComparator(
        node: Node | undefined,
        comparator: Comparator,
    ): Record | undefined {
        let current = node;
        while (current) {
            const comparison = comparator(current.record);
            if (comparison < 0) {
                current = current.left;
            } else if (comparison > 0) {
                current = current.right;
            } else {
                return current.record;
            }
        }
    }

    /**
     * Put a new record, and return the overwritten record if an overwrite occurred.
     * @param record
     * @param noOverwrite - throw a ConstraintError in case of overwrite
     */
    put(record: Record, noOverwrite: boolean = false): Record | undefined {
        if (!this._root) {
            this._root = {
                record,
                left: undefined,
                right: undefined,
                parent: undefined,
                deleted: false,
                // the root is always black in a red-black tree
                red: false,
            };
            this._numNodes++;
            return;
        }
        return this._put(this._root, record, noOverwrite);
    }

    private _put(
        node: Node,
        record: Record,
        noOverwrite: boolean,
    ): Record | undefined {
        const comparison = this._compare(record, node.record);
        if (comparison < 0) {
            if (node.left) {
                return this._put(node.left, record, noOverwrite);
            } else {
                node.left = {
                    record,
                    left: undefined,
                    right: undefined,
                    parent: node,
                    deleted: false,
                    red: true,
                };
                this._onNewNodeInserted(node.left);
            }
        } else if (comparison > 0) {
            if (node.right) {
                return this._put(node.right, record, noOverwrite);
            } else {
                node.right = {
                    record,
                    left: undefined,
                    right: undefined,
                    parent: node,
                    deleted: false,
                    red: true,
                };
                this._onNewNodeInserted(node.right);
            }
        } else if (node.deleted) {
            // undelete
            node.deleted = false;
            node.record = record;
            this._numTombstones--;
        } else if (noOverwrite) {
            // replace not allowed in case of noOverwrite
            throw new ConstraintError();
        } else {
            // replace, don't add, so no need to increment. return the overwritten record
            const overwrittenRecord = node.record;
            node.record = record;
            return overwrittenRecord;
        }
    }

    delete(record: Record): void {
        if (!this._root) {
            return;
        }
        this._delete(this._root, record);
        if (this._numTombstones > this._numNodes * MAX_TOMBSTONE_FACTOR) {
            // to keep the implementation simple, and because most users of fake-indexeddb are not going to be deleting
            // a lot of nodes, just rebuild the whole tree (defragment) if the tree is too full of tombstones,
            // as inspired by the scapegoat tree: https://en.wikipedia.org/wiki/Scapegoat_tree#Deletion
            const records = [...this.getAllRecords()];
            this._root = this._rebuild(records, undefined, false);
            this._numNodes = records.length;
            this._numTombstones = 0;
        }
    }

    private _delete(node: Node | undefined, record: Record): void {
        if (!node) {
            return;
        }
        const comparison = this._compare(record, node.record);
        if (comparison < 0) {
            this._delete(node.left, record);
        } else if (comparison > 0) {
            this._delete(node.right, record);
        } else if (!node.deleted) {
            this._numTombstones++;
            node.deleted = true;
        }
    }

    *getAllRecords(descending: boolean = false): Generator<Record> {
        yield* this.getRecords(EVERYTHING_KEY_RANGE, descending);
    }

    /**
     * Search for records in the binary tree, scoped to the `keyRange` in `descending` order.
     * Optionally you can add a `startRecordOpen` which skips _past_ this record at the start if provided.
     * (Note "start" here depends on descending vs non-descending.)
     * @param keyRange
     * @param descending
     * @param startRecordOpen
     */
    *getRecords(
        keyRange: FDBKeyRange,
        descending: boolean,
        startRecordOpen?: Record,
    ): Generator<Record> {
        yield* this._getRecordsForNode(
            this._root,
            keyRange,
            descending,
            startRecordOpen,
        );
    }

    private *_getRecordsForNode(
        node: Node | undefined,
        keyRange: FDBKeyRange,
        descending: boolean,
        startRecordOpen?: Record,
    ): Generator<Record> {
        if (!node) {
            return;
        }
        yield* this._findRecords(node, keyRange, descending, startRecordOpen);
    }

    private *_findRecords(
        node: Node,
        keyRange: FDBKeyRange,
        descending: boolean,
        startRecordOpen?: Record,
    ): Generator<Record> {
        const { lower, upper } = keyRange;
        let { lowerOpen, upperOpen } = keyRange;
        const {
            record: { key, value },
        } = node;
        let comparingValue = false;

        let lowerComparison = lower === undefined ? -1 : cmpKeys(lower, key);

        if (
            !descending &&
            lowerComparison === 0 &&
            startRecordOpen !== undefined &&
            cmpKeys(key, startRecordOpen.key) === 0
        ) {
            // the lower+ascending key matches startRecordOpen's key, compare by value
            lowerComparison = cmpKeys(startRecordOpen.value, value);
            lowerOpen = true; // implied by startRecordOpen
            comparingValue = true;
        }

        let upperComparison = upper === undefined ? 1 : cmpKeys(upper, key);

        if (
            descending &&
            upperComparison === 0 &&
            startRecordOpen !== undefined &&
            cmpKeys(key, startRecordOpen.key) === 0
        ) {
            // the upper+descending key matches startRecordOpen's key, compare by value
            upperComparison = cmpKeys(startRecordOpen.value, value);
            upperOpen = true; // implied by startRecordOpen
            comparingValue = true;
        }

        // if keys are non-unique then we need to go left/right even for equality
        // else we can just do LT/GT rather than LTE/GTE as a slight optimization
        // note that if we are using startRecordOpen for this branch of the comparison,
        // then we can also assume no duplicates (since key+value combos are unique) and optimize
        const moreLeft =
            this._keysAreUnique || (!descending && comparingValue)
                ? lowerComparison < 0
                : lowerComparison <= 0;
        const moreRight =
            this._keysAreUnique || (descending && comparingValue)
                ? upperComparison > 0
                : upperComparison >= 0;

        // in descending mode we start with rightmost nodes, else leftmost
        const moreStart = descending ? moreRight : moreLeft;
        const moreEnd = descending ? moreLeft : moreRight;
        const start = descending ? "right" : "left";
        const end = descending ? "left" : "right";

        // does the current record actually match the key range?
        const lowerMatches = lowerOpen
            ? lowerComparison < 0
            : lowerComparison <= 0;
        const upperMatches = upperOpen
            ? upperComparison > 0
            : upperComparison >= 0;

        if (moreStart && node[start]) {
            yield* this._findRecords(
                node[start],
                keyRange,
                descending,
                startRecordOpen,
            );
        }

        if (lowerMatches && upperMatches && !node.deleted) {
            yield node.record;
        }

        if (moreEnd && node[end]) {
            yield* this._findRecords(
                node[end],
                keyRange,
                descending,
                startRecordOpen,
            );
        }
    }

    private _onNewNodeInserted(newNode: Node) {
        this._numNodes++;
        this._rebalanceTree(newNode);
    }

    // based on https://en.wikipedia.org/wiki/Red%E2%80%93black_tree#Insertion
    private _rebalanceTree(node: Node) {
        let parent = node.parent!;
        do {
            // case 1 -  no red/black violation
            if (!parent.red) {
                return;
            }
            const grandparent = parent.parent;

            if (!grandparent) {
                // case #4 - parent is the red root, node is also red, so parent goes black
                parent.red = false;
                return;
            }

            const parentIsRightChild = parent === grandparent.right;
            const uncle = parentIsRightChild
                ? grandparent.left
                : grandparent.right;
            if (!uncle || !uncle.red) {
                if (
                    node === (parentIsRightChild ? parent.left : parent.right)
                ) {
                    // case #5 - parent is red but uncle is black
                    this._rotateSubtree(parent, parentIsRightChild);
                    node = parent;
                    parent = parentIsRightChild
                        ? grandparent.right!
                        : grandparent.left!;
                }

                // case #6 - node is "outer" grandchild of grandparent
                this._rotateSubtree(grandparent, !parentIsRightChild);
                parent.red = false;
                grandparent.red = true;
                return;
            }

            // case #2 - parent and uncle are both red, so both of them go black and grandparent goes red
            parent.red = false;
            uncle.red = false;
            grandparent.red = true;
            node = grandparent;
        } while (node.parent ? (parent = node.parent) : false);

        // case #3 - current node is the root, all constraints satisfied
    }

    // based on https://en.wikipedia.org/wiki/Red%E2%80%93black_tree#Implementation
    private _rotateSubtree(node: Node, right: boolean) {
        const parent = node.parent!;
        const newRoot = right ? node.left! : node.right!; // opposite direction
        const newChild = right ? newRoot.right : newRoot.left;

        node[right ? "left" : "right"] = newChild;

        if (newChild) {
            newChild.parent = node;
        }

        newRoot[right ? "right" : "left"] = node;

        newRoot.parent = parent;
        node.parent = newRoot;
        if (parent) {
            parent[node === parent.right ? "right" : "left"] = newRoot;
        } else {
            this._root = newRoot;
        }
        return newRoot;
    }

    // rebuild the whole tree from scratch, used to avoid too many deletion tombstones accumulating
    private _rebuild(
        records: Record[],
        parent: Node | undefined,
        red: boolean,
        startIndex: number = 0,
        endIndex: number = records.length,
    ): Node | undefined {
        const length = endIndex - startIndex;
        if (length <= 0) {
            return undefined;
        }
        const mid = startIndex + (length >>> 1); // the >>> is like Math.floor(length / 2) but fast

        const node: Node = {
            record: records[mid],
            left: undefined,
            right: undefined,
            parent,
            deleted: false,
            red,
        };

        const left = this._rebuild(records, node, !red, startIndex, mid);
        const right = this._rebuild(records, node, !red, mid + 1, endIndex);

        node.left = left;
        node.right = right;

        return node;
    }
}
