import * as assert from "assert";
import TinyQueue from "../../lib/tinyQueue.js";

describe("tinyQueue", () => {
    it("works for basic insertion and retrieval", () => {
        const queue = new TinyQueue<string>();
        queue.push("a");
        queue.push("b");
        queue.push("c");
        assert.deepStrictEqual([...queue], ["a", "b", "c"]);
    });

    it("works for shift()", () => {
        const queue = new TinyQueue<string>();
        queue.push("a");
        queue.push("b");
        queue.push("c");

        assert.equal(queue.shift(), "a");
        assert.deepStrictEqual([...queue], ["b", "c"]);

        assert.equal(queue.shift(), "b");
        assert.deepStrictEqual([...queue], ["c"]);

        assert.equal(queue.shift(), "c");
        assert.deepStrictEqual([...queue], []);

        assert.equal(queue.shift(), undefined);
        assert.deepStrictEqual([...queue], []);

        queue.push("z");

        assert.deepStrictEqual([...queue], ["z"]);

        assert.equal(queue.shift(), "z");
        assert.deepStrictEqual([...queue], []);
    });
});
