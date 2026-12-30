import * as assert from "assert";
import FDBFactory from "../../FDBFactory.js";
import FDBKeyRange from "../../FDBKeyRange.js";
import type FDBDatabase from "../../FDBDatabase.js";
import type FDBRequest from "../../FDBRequest.js";

const result = (request: FDBRequest) =>
    new Promise<any>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

describe("Bounded cursor iteration", () => {
    let db: FDBDatabase;

    beforeEach(async () => {
        const request = new FDBFactory().open("test");
        request.onupgradeneeded = () => {
            const store = request.result.createObjectStore("store");
            store.createIndex("group", "group");
            for (let i = 1; i <= 10; i++) {
                store.add({ group: Math.ceil(i / 2) }, i);
            }
        };
        db = await result(request);
    });

    afterEach(() => db.close());

    for (const direction of ["next", "prev"] as const) {
        const forward = direction === "next";

        it(`avoids rescanning visited records (${direction})`, async () => {
            const store = db.transaction("store").objectStore("store");
            const records = store._rawObjectStore.records;
            const values = records.values.bind(records);
            let visited = 0;
            records.values = function* (...args) {
                for (const record of values(...args)) {
                    visited++;
                    yield record;
                }
            };

            const range = FDBKeyRange.bound(2, 8);
            const request = store.openCursor(range, direction);
            const keys = [];
            let cursor;
            while ((cursor = await result(request))) {
                keys.push(cursor.key);
                cursor.continue();
            }
            const expected = [2, 3, 4, 5, 6, 7, 8];
            assert.deepStrictEqual(
                keys,
                forward ? expected : expected.reverse(),
            );
            // Each step may revisit the current key before finding the next.
            assert.ok(visited <= 2 * keys.length, `visited ${visited} records`);
        });

        it(`respects the endpoint when continuing (${direction})`, async () => {
            const end = forward ? 7 : 3;
            const beyond = forward ? 8 : 2;
            for (const open of [false, true]) {
                const store = db.transaction("store").objectStore("store");
                const range = FDBKeyRange.bound(3, 7, open, open);
                const request = store.openCursor(range, direction);
                const cursor = await result(request);
                cursor.continue(end);
                if (!open) {
                    assert.strictEqual((await result(request)).key, end);
                    cursor.continue(beyond);
                }
                assert.strictEqual(await result(request), null);
            }
        });

        it(`respects a bound changed after continue (${direction})`, async () => {
            const store = db
                .transaction("store", "readwrite")
                .objectStore("store");
            const target = forward ? 2 : 6;
            for (const key of [1, 4, 7, target]) {
                store.add(key, [key]);
            }
            const range = FDBKeyRange.bound([1], [7]);
            const request = store.openCursor(range, direction);
            const cursor = await result(request);
            cursor.continue([target]);
            const bound = forward ? range.lower : range.upper;
            bound[0] = 4;
            assert.deepStrictEqual((await result(request))?.key, [4]);
        });

        it(`rolls back writes if a pending cursor's range becomes invalid (${direction})`, async () => {
            for (const value of [forward ? 0 : 8, NaN]) {
                const tx = db.transaction("store", "readwrite");
                const store = tx.objectStore("store");
                store.clear();
                for (const key of [1, 4, 7]) {
                    store.add(key, [key]);
                }
                const range = forward
                    ? FDBKeyRange.upperBound([7])
                    : FDBKeyRange.lowerBound([1]);
                const request = store.openCursor(range, direction);
                const cursor = await result(request);
                const write = store.add("pending", 0);
                cursor.continue();
                const bound = forward ? range.upper : range.lower;
                bound[0] = value;
                await result(write);
                await assert.rejects(result(request), { name: "DataError" });
                const check = db.transaction("store").objectStore("store");
                assert.strictEqual(await result(check.get(0)), undefined);
            }
        });

        it(`includes duplicate index keys after continuePrimaryKey (${direction})`, async () => {
            const index = db
                .transaction("store")
                .objectStore("store")
                .index("group");
            const range = FDBKeyRange.bound(1, 5, true, true);
            const request = index.openKeyCursor(range, direction);
            const cursor = await result(request);
            const [first, second] = forward ? [5, 6] : [6, 5];
            cursor.continuePrimaryKey(3, first);
            assert.strictEqual((await result(request)).primaryKey, first);
            cursor.continue();
            assert.strictEqual((await result(request)).primaryKey, second);
            cursor.continuePrimaryKey(forward ? 5 : 1, 1);
            assert.strictEqual(await result(request), null);
        });
    }

    it("advances over distinct remaining keys after a deletion (prevunique)", async () => {
        const store = db.transaction("store", "readwrite").objectStore("store");
        const range = FDBKeyRange.bound(1, 5, false, true);
        const request = store.index("group").openCursor(range, "prevunique");
        const cursor = await result(request);
        assert.strictEqual(cursor.primaryKey, 7);
        store.delete(FDBKeyRange.bound(5, 6)); // Remove group 3.
        cursor.advance(2);
        assert.strictEqual((await result(request)).primaryKey, 1);
        cursor.continue();
        assert.strictEqual(await result(request), null);
    });
});
