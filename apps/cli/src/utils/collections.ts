class LinkedList<T> {
  private _head: LinkedListItem<T> | null;
  private _tail: LinkedListItem<T> | null;
  private _length: number;

  constructor(...values: T[]) {
    this._head = this._tail = null;
    this._length = 0;

    if (values.length > 0) {
      values.forEach((value) => {
        this.append(value);
      });
    }
  }

  *iterator(): IterableIterator<T> {
    let currentItem = this._head;

    while (currentItem) {
      yield currentItem.value;
      currentItem = currentItem.next;
    }
  }

  [Symbol.iterator]() {
    return this.iterator();
  }

  get head(): T | null {
    return this._head ? this._head.value : null;
  }

  get tail(): T | null {
    return this._tail ? this._tail.value : null;
  }

  get length(): number {
    return this._length;
  }

  // Adds the element at a specific position inside the linked list
  insert(val: T, previousItem: T, checkDuplicates = false): boolean {
    if (checkDuplicates && this.isDuplicate(val)) {
      return false;
    }

    const newItem: LinkedListItem<T> = new LinkedListItem<T>(val);
    let currentItem: LinkedListItem<T> | null = this._head;

    if (!currentItem) {
      return false;
    }
    while (true) {
      if (currentItem.value === previousItem) {
        newItem.next = currentItem.next;
        newItem.prev = currentItem;
        currentItem.next = newItem;

        if (newItem.next) {
          newItem.next.prev = newItem;
        } else {
          this._tail = newItem;
        }
        this._length++;
        return true;
      }
      if (currentItem.next) {
        currentItem = currentItem.next;
      } else {
        // can't locate previousItem
        return false;
      }
    }
  }

  // Adds the element at the end of the linked list
  append(val: T, checkDuplicates = false): boolean {
    if (checkDuplicates && this.isDuplicate(val)) {
      return false;
    }

    const newItem = new LinkedListItem<T>(val);

    if (!this._tail) {
      this._head = this._tail = newItem;
    } else {
      this._tail.next = newItem;
      newItem.prev = this._tail;
      this._tail = newItem;
    }

    this._length++;
    return true;
  }

  // Add the element at the beginning of the linked list
  prepend(val: T, checkDuplicates = false): boolean {
    if (checkDuplicates && this.isDuplicate(val)) {
      return false;
    }

    const newItem = new LinkedListItem<T>(val);

    if (!this._head) {
      this._head = this._tail = newItem;
    } else {
      newItem.next = this._head;
      this._head.prev = newItem;
      this._head = newItem;
    }

    this._length++;
    return true;
  }

  remove(val: T): T | undefined {
    let currentItem = this._head;

    if (!currentItem) {
      return;
    }

    if (currentItem.value === val) {
      this._head = currentItem.next;
      if (this._head) {
        this._head.prev = null;
      } else {
        // The only item was removed.
        this._tail = null;
      }
      currentItem.next = currentItem.prev = null;
      this._length--;
      return currentItem.value;
    }
    while (true) {
      // The head was checked above, and every later item has a previous one.
      const previousItem = currentItem.prev;
      if (currentItem.value === val && previousItem) {
        if (currentItem.next) {
          // special case for last element
          previousItem.next = currentItem.next;
          currentItem.next.prev = previousItem;
          currentItem.next = currentItem.prev = null;
        } else {
          previousItem.next = null;
          this._tail = previousItem;
          currentItem.next = currentItem.prev = null;
        }
        this._length--;
        return currentItem.value;
      }
      if (currentItem.next) {
        currentItem = currentItem.next;
      } else {
        return;
      }
    }
  }

  removeHead(): T | undefined {
    const currentItem = this._head;

    // empty list
    if (!currentItem) {
      return;
    }

    // single item list
    if (!currentItem.next) {
      this._head = null;
      this._tail = null;

      // full list
    } else {
      currentItem.next.prev = null;
      this._head = currentItem.next;
      currentItem.next = currentItem.prev = null;
    }

    this._length--;
    return currentItem.value;
  }

  removeTail(): T | undefined {
    const currentItem = this._tail;

    // empty list
    if (!currentItem) {
      return;
    }

    // single item list
    if (!currentItem.prev) {
      this._head = null;
      this._tail = null;

      // full list
    } else {
      currentItem.prev.next = null;
      this._tail = currentItem.prev;
      currentItem.next = currentItem.prev = null;
    }

    this._length--;
    return currentItem.value;
  }

  first(num: number): T[] {
    const iter = this.iterator();
    const result: T[] = [];

    const n = Math.min(num, this.length);

    for (let i = 0; i < n; i++) {
      const val = iter.next();
      result.push(val.value);
    }
    return result;
  }

  toArray(): T[] {
    return Array.from(this);
  }

  private isDuplicate(val: T): boolean {
    const set = new Set(this.toArray());
    return set.has(val);
  }
}

class LinkedListItem<T> {
  value: T;
  next: LinkedListItem<T> | null;
  prev: LinkedListItem<T> | null;

  constructor(val: T) {
    this.value = val;
    this.next = null;
    this.prev = null;
  }
}

export class Stack<T> extends LinkedList<T> {
  get top() {
    return this.head;
  }

  get size() {
    return this.length;
  }

  push(val: T) {
    this.prepend(val);
  }

  pop(): T | undefined {
    return this.removeHead();
  }
}
