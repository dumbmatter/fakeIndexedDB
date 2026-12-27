import * as assert from "assert";
import fakeIndexedDB from "../../fakeIndexedDB.js";
import type FDBDatabase from "../../FDBDatabase.js";
import type FDBRequest from "../../FDBRequest.js";

const requestToPromise = (request: FDBRequest) =>
    new Promise<any>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

const openDatabase = async (): Promise<FDBDatabase> => {
    const request = fakeIndexedDB.open("test" + Math.random());
    request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("store");
        store.createIndex("byName", "name");
    };
    return requestToPromise(request);
};

describe("returned keys", () => {
    for (const method of ["add", "put"] as const) {
        it(`${method} returns a copy of a compound key`, async () => {
            const db = await openDatabase();
            const store = db
                .transaction("store", "readwrite")
                .objectStore("store");
            const key = ["a", new Date(0)];
            const request = store[method]({ name: "a" }, key);
            const result = await requestToPromise(request);
            result[1].setTime(1);
            assert.strictEqual(request.result, result);

            const read = db.transaction("store").objectStore("store");
            assert.deepStrictEqual(await requestToPromise(read.getAllKeys()), [
                key,
            ]);
            db.close();
        });
    }

    it("index.getKey returns a copy of the primary key", async () => {
        const db = await openDatabase();
        const store = db.transaction("store", "readwrite").objectStore("store");
        const key = new Date(0);
        await requestToPromise(store.add({ name: "a" }, key));
        const result = await requestToPromise(
            store.index("byName").getKey("a"),
        );
        result.setTime(1);

        const read = db.transaction("store").objectStore("store");
        assert.deepStrictEqual(await requestToPromise(read.get(key)), {
            name: "a",
        });
        db.close();
    });
});
