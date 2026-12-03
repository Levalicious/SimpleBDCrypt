// Which of many changes make something fail. A trial has three answers:
// "fails", "passes" and "cannot say".

/**
 * A set of `changes` that fails by itself and that stops failing if any one of
 * them is left out. `trial` is asked about lists of changes; with all of them
 * it has to fail, with none it must not. There may be other such sets.
 *
 * Tries each half alone, and only then parts of both: the second half is
 * reduced beside what is left of the first, not beside all of it.
 */
export const search = async (changes, trial) => {
    const fails = async (list) => await trial(list) === "fails";
    const reduce = async (list, kept) => {
        if (list.length === 1) return list;
        const middle = list.length >> 1, left = list.slice(0, middle), right = list.slice(middle);
        if (await fails([...left, ...kept])) return reduce(left, kept);
        if (await fails([...right, ...kept])) return reduce(right, kept);
        const some = await reduce(left, [...right, ...kept]);
        return [...some, ...await reduce(right, [...some, ...kept])];
    };
    let found = await reduce(changes, []);
    // changes that depend on each other can leave more than is needed
    for (let i = 0; found.length > 1 && i < found.length;) {
        const without = found.filter((_, k) => k !== i);
        if (await fails(without)) { found = without; i = 0; } else i++;
    }
    return found;
};
