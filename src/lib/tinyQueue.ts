interface TinyNode<T> {
    item: T;
    next: TinyNode<T> | undefined;
}

/**
 * FIFO linked-list queue borrowed from https://github.com/nolanlawson/tiny-queue/blob/55ad21e/index.js
 * We _could_ just use that package directly, but fakeIndexedDB currently has no dependencies, plus it lacks
 * a .d.ts file and it's small anyway. And the license is the same as ours (Apache).
 */
class TinyQueue<T> implements Iterable<T> {
    length = 0;
    last: TinyNode<T> | undefined = undefined;
    first: TinyNode<T> | undefined = undefined;

    push(item: T) {
        const node = { item: item, next: undefined };
        if (this.last) {
            this.last = this.last.next = node;
        } else {
            this.last = this.first = node;
        }
        this.length++;
    }

    shift() {
        const node = this.first;
        if (node) {
            this.first = node.next;
            if (!--this.length) {
                this.last = undefined;
            }
            return node.item;
        }
    }

    *[Symbol.iterator](): Iterator<T> {
        let node = this.first;
        while (node) {
            yield node.item;
            node = node.next;
        }
    }
}

export default TinyQueue;
