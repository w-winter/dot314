import { matchesGlob } from "node:path";

interface Policy {
    include: string[];
    exclude: string[];
}

// fnmatch treats a path as one string: * crosses directories and matches leading dots.
// A NUL cannot occur in a Git path, so it can stand in for the separator.
function flat(path: string) {
    return "_" + path.replaceAll("/", "\0");
}

export function included(path: string, policy: Policy) {
    const file = flat(path);
    const matches = (pattern: string) =>
        matchesGlob(file, flat(pattern)) ||
        (pattern.startsWith("**/") && matchesGlob(file, flat(pattern.slice(3))));
    return policy.include.some(matches) && !policy.exclude.some(matches);
}
