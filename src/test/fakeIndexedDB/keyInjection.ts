import * as assert from "assert";
import fakeIndexedDB from "../../fakeIndexedDB.js";
import canInjectKey from "../../lib/canInjectKey.js";
import Database from "../../lib/Database.js";
import ObjectStore from "../../lib/ObjectStore.js";
import type FDBDatabase from "../../FDBDatabase.js";
import type FDBRequest from "../../FDBRequest.js";
import type FDBTransaction from "../../FDBTransaction.js";

const requestToPromise = (request: FDBRequest) =>
    new Promise<any>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

const transactionToPromise = (tx: FDBTransaction) =>
    new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
    });

const openDatabase = (keyPath: string): Promise<FDBDatabase> => {
    const request = fakeIndexedDB.open("test" + Math.random());
    request.onupgradeneeded = () => {
        request.result.createObjectStore("store", {
            keyPath,
            autoIncrement: true,
        });
    };
    return requestToPromise(request);
};

describe("key injection", () => {
    describe("canInjectKey", () => {
        it("returns false for null at root or nested key path segments", () => {
            assert.strictEqual(canInjectKey("id", null), false);
            assert.strictEqual(canInjectKey("a.id", null), false);
            assert.strictEqual(canInjectKey("a.b.id", null), false);
            assert.strictEqual(canInjectKey("a.id", { a: null }), false);
            assert.strictEqual(canInjectKey("a.b.id", { a: null }), false);
            assert.strictEqual(
                canInjectKey("a.b.id", { a: { b: null } }),
                false,
            );

            const nullProtoWithNull = Object.assign(Object.create(null), {
                a: null,
            });
            assert.strictEqual(canInjectKey("a.id", nullProtoWithNull), false);
            assert.strictEqual(
                canInjectKey("a.b.id", nullProtoWithNull),
                false,
            );

            const arrayWithNull: any = [1];
            arrayWithNull.a = null;
            assert.strictEqual(canInjectKey("a.id", arrayWithNull), false);
            assert.strictEqual(canInjectKey("a.b.id", arrayWithNull), false);
            assert.strictEqual(canInjectKey("length.id", [1, 2]), false);
        });

        it("returns false for primitives at root or nested key path segments", () => {
            for (const primitive of [
                undefined,
                0,
                123,
                "",
                "str",
                true,
                false,
                Symbol(),
            ]) {
                assert.strictEqual(canInjectKey("id", primitive), false);
                assert.strictEqual(canInjectKey("a.id", primitive), false);
                assert.strictEqual(
                    canInjectKey("a.id", { a: primitive }),
                    false,
                );
                assert.strictEqual(
                    canInjectKey("a.b.id", { a: primitive }),
                    false,
                );
                assert.strictEqual(
                    canInjectKey("a.b.id", { a: { b: primitive } }),
                    false,
                );
            }
        });

        it("returns true for objects, arrays, and missing intermediate segments", () => {
            assert.strictEqual(canInjectKey("id", {}), true);
            assert.strictEqual(canInjectKey("id", []), true);
            assert.strictEqual(canInjectKey("id", Object.create(null)), true);
            assert.strictEqual(canInjectKey("a.id", {}), true);
            assert.strictEqual(canInjectKey("a.id", { a: {} }), true);
            assert.strictEqual(canInjectKey("a.id", { a: [] }), true);
            assert.strictEqual(canInjectKey("a.b.id", {}), true);
            assert.strictEqual(canInjectKey("a.b.id", { a: {} }), true);
            assert.strictEqual(
                canInjectKey("a.id", Object.create({ a: null })),
                true,
            );
            assert.strictEqual(
                canInjectKey("a.b.id", Object.create({ a: null })),
                true,
            );
        });
    });

    describe("ObjectStore.storeRecord", () => {
        it("throws DataError without advancing keyGenerator for null targets", () => {
            const rawDb = new Database("test", 1);

            const singleStore = new ObjectStore(rawDb, "s1", "id", true);
            assert.throws(
                () =>
                    singleStore.storeRecord(
                        { key: undefined, value: null },
                        false,
                    ),
                { name: "DataError" },
            );
            assert.strictEqual(singleStore.keyGenerator?.num, 0);

            const nullProto = Object.create(null);
            assert.strictEqual(
                singleStore.storeRecord(
                    { key: undefined, value: nullProto },
                    false,
                ),
                1,
            );
            assert.strictEqual(nullProto.id, 1);

            const twoSegStore = new ObjectStore(rawDb, "s2", "a.id", true);
            assert.throws(
                () =>
                    twoSegStore.storeRecord(
                        { key: undefined, value: null },
                        false,
                    ),
                { name: "DataError" },
            );
            assert.throws(
                () =>
                    twoSegStore.storeRecord(
                        { key: undefined, value: { a: null } },
                        false,
                    ),
                { name: "DataError" },
            );
            assert.throws(
                () =>
                    twoSegStore.storeRecord(
                        {
                            key: undefined,
                            value: Object.assign(Object.create(null), {
                                a: null,
                            }),
                        },
                        false,
                    ),
                { name: "DataError" },
            );
            assert.strictEqual(twoSegStore.keyGenerator?.num, 0);

            const threeSegStore = new ObjectStore(rawDb, "s3", "a.b.id", true);
            assert.throws(
                () =>
                    threeSegStore.storeRecord(
                        { key: undefined, value: { a: null } },
                        false,
                    ),
                { name: "DataError" },
            );
            assert.throws(
                () =>
                    threeSegStore.storeRecord(
                        { key: undefined, value: { a: { b: null } } },
                        false,
                    ),
                { name: "DataError" },
            );
            assert.strictEqual(threeSegStore.keyGenerator?.num, 0);
            assert.strictEqual(
                threeSegStore.storeRecord({ key: undefined, value: {} }, false),
                1,
            );
        });
    });

    describe("FDBObjectStore.add and put", () => {
        it("throws DataError synchronously for null with single-segment keyPath without incrementing keyGenerator", async () => {
            const db = await openDatabase("id");
            const tx = db.transaction("store", "readwrite");
            const store = tx.objectStore("store");

            assert.throws(() => store.add(null), { name: "DataError" });
            assert.throws(() => store.put(null), { name: "DataError" });
            assert.throws(() => store.add({ id: null }), { name: "DataError" });
            assert.throws(() => store.put({ id: null }), { name: "DataError" });

            const key1 = await requestToPromise(store.add({ name: "first" }));
            assert.strictEqual(key1, 1);

            const key2 = await requestToPromise(store.add([1, 2]));
            assert.strictEqual(key2, 2);

            const key5 = await requestToPromise(store.put({ id: 5 }));
            assert.strictEqual(key5, 5);

            assert.throws(() => store.put(null), { name: "DataError" });
            assert.throws(() => store.add(null), { name: "DataError" });

            const key6 = await requestToPromise(store.put({}));
            assert.strictEqual(key6, 6);

            await transactionToPromise(tx);

            const readStore = db.transaction("store").objectStore("store");
            assert.deepStrictEqual(await requestToPromise(readStore.get(1)), {
                name: "first",
                id: 1,
            });
            const storedArr = await requestToPromise(readStore.get(2));
            assert.ok(Array.isArray(storedArr));
            assert.strictEqual((storedArr as any).id, 2);
            assert.deepStrictEqual(await requestToPromise(readStore.get(6)), {
                id: 6,
            });

            db.close();
        });

        it("throws DataError synchronously for null and nested null with two-segment keyPath without incrementing keyGenerator", async () => {
            const db = await openDatabase("a.id");
            const tx = db.transaction("store", "readwrite");
            const store = tx.objectStore("store");

            const arrayWithNull: any = [1];
            arrayWithNull.a = null;

            for (const badValue of [
                null,
                { a: null },
                { a: { id: null } },
                { a: 0 },
                { a: 123 },
                { a: "" },
                { a: "str" },
                { a: undefined },
                Object.assign(Object.create(null), { a: null }),
                arrayWithNull,
            ]) {
                assert.throws(() => store.add(badValue), { name: "DataError" });
                assert.throws(() => store.put(badValue), { name: "DataError" });
            }

            const key1 = await requestToPromise(store.add({ a: {} }));
            const key2 = await requestToPromise(store.put({}));
            const key3 = await requestToPromise(store.add({ a: [] }));
            assert.strictEqual(key1, 1);
            assert.strictEqual(key2, 2);
            assert.strictEqual(key3, 3);

            await transactionToPromise(tx);

            const readStore = db.transaction("store").objectStore("store");
            assert.deepStrictEqual(await requestToPromise(readStore.get(1)), {
                a: { id: 1 },
            });
            assert.deepStrictEqual(await requestToPromise(readStore.get(2)), {
                a: { id: 2 },
            });
            const stored3 = await requestToPromise(readStore.get(3));
            assert.ok(Array.isArray(stored3.a));
            assert.strictEqual(stored3.a.id, 3);

            db.close();
        });

        it("throws DataError synchronously for array length intermediate segment without incrementing keyGenerator", async () => {
            const db = await openDatabase("length.id");
            const tx = db.transaction("store", "readwrite");
            const store = tx.objectStore("store");

            assert.throws(() => store.add([1, 2]), { name: "DataError" });
            assert.throws(() => store.put([1, 2]), { name: "DataError" });

            const key1 = await requestToPromise(store.add({}));
            assert.strictEqual(key1, 1);

            await transactionToPromise(tx);

            const readStore = db.transaction("store").objectStore("store");
            assert.deepStrictEqual(await requestToPromise(readStore.get(1)), {
                length: { id: 1 },
            });

            db.close();
        });

        it("throws DataError synchronously for null and nested null with three-segment keyPath without incrementing keyGenerator", async () => {
            const db = await openDatabase("a.b.id");
            const tx = db.transaction("store", "readwrite");
            const store = tx.objectStore("store");

            for (const badValue of [null, { a: null }, { a: { b: null } }]) {
                assert.throws(() => store.add(badValue), { name: "DataError" });
                assert.throws(() => store.put(badValue), { name: "DataError" });
            }

            const key1 = await requestToPromise(store.add({}));
            assert.strictEqual(key1, 1);

            await transactionToPromise(tx);

            const readStore = db.transaction("store").objectStore("store");
            assert.deepStrictEqual(await requestToPromise(readStore.get(1)), {
                a: { b: { id: 1 } },
            });

            db.close();
        });
    });
});
