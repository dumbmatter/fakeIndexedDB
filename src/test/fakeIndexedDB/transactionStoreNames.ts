import * as assert from "assert";
import fakeIndexedDB from "../../fakeIndexedDB.js";
import type FDBDatabase from "../../FDBDatabase.js";

const openDatabase = (): Promise<FDBDatabase> =>
    new Promise((resolve, reject) => {
        const request = fakeIndexedDB.open("test" + Math.random());
        request.onupgradeneeded = (e: any) => {
            const db = e.target.result;
            db.createObjectStore("store1");
            db.createObjectStore("store2");
            db.createObjectStore("1");
        };
        request.onsuccess = (e: any) => resolve(e.target.result);
        request.onerror = (e: any) => reject(e.target.error);
    });

describe("IDBDatabase.transaction", () => {
    it("accepts db.objectStoreNames and other iterables as store names", async () => {
        const db = await openDatabase();

        const tx1 = db.transaction(db.objectStoreNames);
        assert.deepEqual(Array.from(tx1.objectStoreNames), [
            "1",
            "store1",
            "store2",
        ]);

        const tx2 = db.transaction(new Set(["store2", "store1"]), "readwrite");
        assert.equal(tx2.mode, "readwrite");
        assert.deepEqual(Array.from(tx2.objectStoreNames), [
            "store1",
            "store2",
        ]);

        db.close();
    });

    it("converts store names that are not iterable to a string", async () => {
        const db = await openDatabase();

        const tx = db.transaction(1 as any);
        assert.deepEqual(Array.from(tx.objectStoreNames), ["1"]);

        db.close();
    });

    it("throws a TypeError for the versionchange mode", async () => {
        const db = await openDatabase();

        assert.throws(() => db.transaction("store1", "versionchange"), {
            name: "TypeError",
        });
        assert.throws(() => db.transaction([], "versionchange"), {
            name: "InvalidAccessError",
        });
        assert.throws(() => db.transaction("nope", "versionchange"), {
            name: "NotFoundError",
        });

        db.close();
    });
});
