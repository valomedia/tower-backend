// Copyright (c) 2026 valo.media GmbH
// All rights reserved.

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
    copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync,
    rmSync, symlinkSync, writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const project = fileURLToPath(new URL('../', import.meta.url));
// Tests must not reuse an index or Git configuration inherited from a parent commit.
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
environment.GIT_CONFIG_GLOBAL = '/dev/null';
environment.GIT_CONFIG_NOSYSTEM = '1';

/** Run a bounded command in a fixture and assert its expected exit status. */
function run(root, command, args, {success = true, env = {}} = {}) {
    const result = spawnSync(command, args, {
        cwd: root, env: {...environment, ...env}, encoding: 'utf8', timeout: 120_000
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    const output = result.stdout + result.stderr;
    if (success) {assert.equal(result.status, 0, output);}
    else {assert.notEqual(result.status, 0, output);}
    return output;
}

/** Create a minimal real Git repository using this project's documentation tooling. */
function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), 'tower-docs-test-'));
    t.after(() => rmSync(root, {recursive: true, force: true}));
    for (const file of [
        'package.json', 'src/package.json', 'tsconfig.json', 'tsconfig.docs.json', 'typedoc.json',
        'scripts/typedoc-validation.mjs', 'scripts/check-docs.sh', '.githooks/pre-commit'
    ]) {
        mkdirSync(dirname(join(root, file)), {recursive: true});
        copyFileSync(join(project, file), join(root, file));
    }
    symlinkSync(join(project, 'src/node_modules'), join(root, 'src/node_modules'), 'dir');
    writeFileSync(join(root, '.gitignore'), 'node_modules\n');
    writeFileSync(join(root, 'src/api.ts'), source('Staged API documentation.'));
    writeFileSync(join(root, 'src/other.ts'), source('Another module keeps module routing enabled.'));
    run(root, 'git', ['init', '--quiet']);
    run(root, 'git', ['config', 'user.name', 'Docs Test']);
    run(root, 'git', ['config', 'user.email', 'docs-test@example.invalid']);
    run(root, 'npm', ['run', 'prepare']);
    assert.equal(run(root, 'git', ['config', 'core.hooksPath']).trim(), '.githooks');
    return root;
}

/** Return documented source with a recognizable summary for index/worktree tests. */
function source(summary) {
    return `/** Fixture API. @module */
/** ${summary}
 * @param name Name to greet.
 */
export function greet(name: string): string { return name; }
`;
}

/** Read fixture files as text. */
function read(root, path) {return readFileSync(join(root, path), 'utf8');}

/** Stage a fixture and make a real commit through its installed hook. */
function commit(root) {
    run(root, 'git', ['add', '.']);
    run(root, 'git', ['commit', '--quiet', '-m', 'test: documentation fixture']);
}

test('rejects undocumented rendered declarations, signatures, parameters and nested members', t => {
    const root = fixture(t);
    run(root, 'npm', ['run', 'docs']);
    const previous = read(root, 'docs/api/api.md');
    // A new, unreferenced source module must be discovered too.
    writeFileSync(join(root, 'src/undocumented.ts'), `
export const missingVariable = 1;
export interface MissingInterface { missingProperty: string; }
export type MissingAlias = string;
export enum MissingEnum { MissingMember }
export namespace MissingNamespace { export const member = 1; }
export function missingFunction(): void {}
/** A function with an undocumented argument. */
export function missingParameter(argument: string): void { void argument; }
/** A function with an undocumented generic. */
export function missingGeneric<T>(): T | undefined { return undefined; }
/** A documented object argument with undocumented descendants.
 * @param options Options to process.
 */
export function nested(options: {
    missingNestedProperty: string;
    /** Nested callback. */
    callback: (missingCallbackParameter: string) => void;
    /** Nested lookup. */
    lookup: { [key: string]: string };
}): void { void options; }
/** A documented function with an undocumented inferred return property. */
export function inferred() { return {missingReturnProperty: 1}; }
/** A documented function with an undocumented return index signature. */
export function indexed(): {[key: string]: string} { return {}; }
/** A class with undocumented members. */
export class Example {
    constructor(value: string) { void value; }
    method(): void {}
    get accessor(): string { return ''; }
}
`);
    const output = run(root, 'npm', ['run', 'docs'], {success: false});
    for (const name of [
        'undocumented (Module)', 'missingVariable (Variable)', 'MissingInterface (Interface)',
        'missingProperty (Property)', 'MissingAlias (TypeAlias)', 'MissingEnum (Enum)', 'MissingMember (EnumMember)',
        'MissingNamespace (Namespace)', 'missingFunction (CallSignature)', 'argument (Parameter)',
        'missingGeneric.T (TypeParameter)', 'missingNestedProperty (Property)', 'missingCallbackParameter (Parameter)',
        'lookup.__type.__index (IndexSignature)', 'missingReturnProperty (Property)',
        'indexed.__type.__index (IndexSignature)', 'Example.constructor (ConstructorSignature)',
        'Example.method (CallSignature)', 'Example.accessor (GetSignature)'
    ]) {
        assert.ok(output.includes(name), `Expected a documentation failure for ${name}:\n${output}`);
    }
    assert.equal(read(root, 'docs/api/api.md'), previous, 'Validation failure must not replace existing docs');
});

test('requires comments on inferred destructured parameter properties', t => {
    const root = fixture(t);
    const documented = `/** Inferred options. @module */
/** Greet by name.
 * @param options Greeting options.
 * @param options.name Name to greet.
 */
export function greet({name = 'hello'} = {}): string { return name; }
`;
    writeFileSync(join(root, 'src/inferred.ts'), documented);
    run(root, 'npm', ['run', 'docs']);
    assert.match(read(root, 'docs/api/inferred.md'), /Name to greet/);
    writeFileSync(join(root, 'src/inferred.ts'), documented.replace(' * @param options.name Name to greet.\n', ''));
    assert.match(run(root, 'npm', ['run', 'docs'], {success: false}), /name \(Property\)/);
});

test('requires comments on source-less mapped properties in returns and nested members', t => {
    const root = fixture(t);
    commit(root);
    const page = read(root, 'docs/api/api.md');
    const head = run(root, 'git', ['rev-parse', 'HEAD']);
    writeFileSync(join(root, 'src/mapped.ts'), `/** Mapped properties. @module */
/** Return a mapped object. */
export function mapped(): { [key in 'one' | 'two']: string } { return {one: '', two: ''}; }
/** Return nested mapped properties. */
export function nested(): {
    /** Nested values. */
    values: { [key in 'three' | 'four']: string };
} { return {values: {three: '', four: ''}}; }
/** Configuration with mapped properties. */
export interface Config {
    /** Configuration values. */
    values: { [key in 'five' | 'six']: string };
}
`);
    run(root, 'git', ['add', 'src/mapped.ts']);
    const tree = run(root, 'git', ['write-tree']);
    for (const output of [
        run(root, 'npm', ['run', 'docs'], {success: false}),
        run(root, 'git', ['commit', '--quiet', '-m', 'test: undocumented mapped properties'], {success: false})
    ]) {
        for (const name of ['one', 'two', 'three', 'four', 'five', 'six']) {
            assert.ok(output.includes(`${name} (Property)`), output);
        }
    }
    assert.equal(run(root, 'git', ['write-tree']), tree);
    assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
    assert.equal(read(root, 'docs/api/api.md'), page);
    assert.equal(existsSync(join(root, 'docs/api/mapped.md')), false);

    writeFileSync(join(root, 'src/mapped.ts'), `/** Documented mapped properties. @module */
/** Field definitions. */
export interface Fields {
    /** First field. */
    one: string;
    /** Second field. */
    two: string;
}
/** Return a mapping of documented fields. */
export function mapped(): { [key in keyof Fields]: string } { return {one: '', two: ''}; }
/** Return explicitly documented fields. */
export function explicit(): {
    /** Explicit field. */
    value: string;
} { return {value: ''}; }
`);
    run(root, 'npm', ['run', 'docs']);
    commit(root);
    const mappedPage = read(root, 'docs/api/mapped.md');
    assert.match(mappedPage, /First field/);
    assert.match(mappedPage, /Second field/);
    assert.match(mappedPage, /Explicit field/);
});

test('excludes source-less members inherited from an external declaration', t => {
    const root = fixture(t);
    // Put this fixture-only dependency outside the shared src/node_modules link.
    const dependency = join(root, 'node_modules/external-api');
    mkdirSync(dependency, {recursive: true});
    writeFileSync(join(dependency, 'package.json'), JSON.stringify({name: 'external-api', types: 'index.d.ts'}));
    writeFileSync(join(dependency, 'index.d.ts'), `export interface External {
    [key: string]: { [key in 'one' | 'two']: string };
}
`);
    writeFileSync(join(root, 'src/external.ts'), `/** External members. @module */
import type {External} from 'external-api';
/** Extends an external contract without owning its members. */
export interface Derived extends External {}
`);
    run(root, 'npm', ['run', 'docs']);
    assert.match(read(root, 'docs/api/external.md'), /Extends an external contract/);
});

test('accepts documented inline callbacks and still requires their own parameter comments', t => {
    const root = fixture(t);
    const documented = `/** Callbacks. @module */
/** Invoke the supplied callback.
 * @param cb Callback to invoke.
 */
export function invoke(cb: () => void): void { cb(); }
/** Invoke a callback supplied through options.
 * @param options Callback options.
 */
export function configured(options: {
    /** Callback receiving the greeting.
     * @param value Greeting to pass along.
     */
    callback: (value: string) => void;
}): void { options.callback('hello'); }
`;
    writeFileSync(join(root, 'src/callbacks.ts'), documented);
    run(root, 'npm', ['run', 'docs']);
    assert.match(read(root, 'docs/api/callbacks.md'), /Callback receiving the greeting/);
    writeFileSync(join(root, 'src/callbacks.ts'), documented.replace('     * @param value Greeting to pass along.\n', ''));
    assert.match(run(root, 'npm', ['run', 'docs'], {success: false}), /value \(Parameter\)/);
});

test('requires index-signature parameter comments in top-level and nested types', t => {
    const root = fixture(t);
    const documented = `/** Lookups. @module */
import type {APIGatewayProxyEventHeaders} from 'aws-lambda';
/** Lookup interface. */
export interface Lookup {
    /** Lookup entries.
     * @param key Entry name.
     */
    [key: string]: string;
}
/** Lookup alias. */
export type Alias = {
    /** Alias entries.
     * @param key Entry name.
     */
    [key: string]: string;
};
/** Read a lookup.
 * @param values Entries to read.
 */
export function read(values: {
    /** Parameter entries.
     * @param key Entry name.
     */
    [key: string]: string;
}): void { void values; }
/** Return a lookup. */
export function returned(): {
    /** Returned entries.
     * @param key Entry name.
     */
    [key: string]: string;
} { return {}; }
/** Headers inherited from a dependency are not project-owned. */
export interface Headers extends APIGatewayProxyEventHeaders {}
/** Index signatures inherited from the standard library are not project-owned. */
export interface Names extends ReadonlyArray<string> {}
`;
    writeFileSync(join(root, 'src/lookups.ts'), documented);
    run(root, 'npm', ['run', 'docs']);
    assert.match(read(root, 'docs/api/lookups.md'), /`key`: `string`/);
    writeFileSync(join(root, 'src/lookups.ts'), documented.replaceAll('     * @param key Entry name.\n', ''));
    const output = run(root, 'npm', ['run', 'docs'], {success: false});
    for (const name of ['Lookup', 'Alias.__type', 'read.values.__type', 'returned.__type']) {
        assert.ok(output.includes(`${name}.__index.key (Parameter)`), output);
    }
});

test('accepts documented inline constructors and still requires their own parameter comments', t => {
    const root = fixture(t);
    const documented = `/** Constructors. @module */
/** Create an object.
 * @param ctor Constructor to invoke.
 */
export function create(ctor: new () => object): object { return new ctor(); }
/** Create an object with options.
 * @param options Construction options.
 */
export function configured(options: {
    /** Default constructor. */
    ctor: new () => object;
    /** Named constructor.
     * @param label Initial label.
     */
    named: new (label: string) => object;
}): object { return new options.named('hello'); }
/** Construction configuration. */
export interface Config {
    /** Constructor to instantiate. */
    ctor: new () => object;
    /** Named interface constructor.
     * @param label Initial label.
     */
    named: new (label: string) => object;
}
/** Constructor alias.
 * @param label Initial label.
 */
export type Constructor = new (label: string) => object;
`;
    writeFileSync(join(root, 'src/constructors.ts'), documented);
    run(root, 'npm', ['run', 'docs']);
    assert.match(read(root, 'docs/api/constructors.md'), /Default constructor/);
    assert.match(read(root, 'docs/api/constructors.md'), /new \(`label`\)/);
    assert.match(read(root, 'docs/api/constructors.md'), /Constructor to instantiate/);
    writeFileSync(join(root, 'src/constructors.ts'), documented.replaceAll('     * @param label Initial label.\n', ''));
    const output = run(root, 'npm', ['run', 'docs'], {success: false});
    for (const name of ['configured.options.__type.named.__type', 'Config.named.__type']) {
        assert.ok(output.includes(`${name}.label (Parameter)`), output);
    }
    writeFileSync(join(root, 'src/constructors.ts'), documented.replace('    /** Constructor to instantiate. */\n', ''));
    assert.match(run(root, 'npm', ['run', 'docs'], {success: false}), /Config\.ctor \(Property\)/);
});

test('accepts documented constructor types through compound wrappers without hiding missing comments', t => {
    const root = fixture(t);
    const documented = `/** Wrapped constructors. @module */
/** Construction options. */
export interface Config {
    /** Constructor to use if present. */
    ctor: (new () => object) | undefined;
    /** Available constructors. */
    ctors: (new () => object)[];
    /** Intersected constructor. */
    intersection: (new () => object) & {
        /** Constructor marker. */
        readonly tag: string;
    };
    /** Constructor tuple. */
    tuple: [new () => object, optional?: new () => object, ...rest: (new () => object)[]];
    /** Readonly constructors. */
    readonlyCtors: readonly (new () => object)[];
    /** Deferred constructor. */
    promised: Promise<new () => object>;
    /** Combined wrappers. */
    combined: readonly [(new () => object)[] | undefined];
    /** Named constructors. */
    named: (
        /** Construct a named object.
         * @param label Initial label.
         */
        new (label: string) => object
    )[];
    /** Optional named constructor. */
    optionalNamed: (
        /** Construct an optional named object.
         * @param label Initial label.
         */
        new (label: string) => object
    ) | undefined;
    /** Nested configuration. */
    nested: {
        /** Nested constructor. */
        ctor: (new () => object)[];
    };
}
/** Construct with a union-wrapped parameter.
 * @param ctor Optional constructor.
 */
export function create(ctor: (new () => object) | undefined): object { return ctor ? new ctor() : {}; }
/** Construct with an array-wrapped parameter.
 * @param ctors Available constructors.
 */
export function createAll(ctors: (new () => object)[]): object[] { return ctors.map(ctor => new ctor()); }
/** Construct with a named union-wrapped parameter.
 * @param ctor Optional named constructor.
 */
export function createNamed(ctor: (
    /** Construct a named object.
     * @param label Initial label.
     */
    new (label: string) => object
) | undefined): object { return ctor ? new ctor('hello') : {}; }
/** Construct with named array-wrapped parameters.
 * @param ctors Named constructors.
 */
export function createAllNamed(ctors: (
    /** Construct a named object.
     * @param label Initial label.
     */
    new (label: string) => object
)[]): object[] { return ctors.map(ctor => new ctor('hello')); }
`;
    writeFileSync(join(root, 'src/constructors.ts'), documented);
    run(root, 'npm', ['run', 'docs']);
    commit(root);
    const page = read(root, 'docs/api/constructors.md');
    assert.match(page, /Constructor to use if present/);
    assert.match(page, /Available constructors/);
    writeFileSync(join(root, 'src/constructors.ts'), documented.replace(/^ +\* @param label Initial label\.\n/gm, ''));
    const output = run(root, 'npm', ['run', 'docs'], {success: false});
    for (const name of ['Config.named', 'Config.optionalNamed', 'createNamed.ctor', 'createAllNamed.ctors']) {
        assert.ok(output.includes(`${name}.__type.label (Parameter)`), output);
    }
    writeFileSync(join(root, 'src/constructors.ts'), documented
        .replace('    /** Constructor to use if present. */\n', '')
        .replace('        /** Nested constructor. */\n', ''));
    const missingOwner = run(root, 'npm', ['run', 'docs'], {success: false});
    assert.match(missingOwner, /Config\.ctor \(Property\)/);
    assert.match(missingOwner, /Config\.nested\.__type\.ctor \(Property\)/);
    assert.equal(read(root, 'docs/api/constructors.md'), page);
});

test('requires comments on rendered synthetic constructors in generation and the hook', t => {
    const root = fixture(t);
    commit(root);
    const previous = read(root, 'docs/api/api.md');
    writeFileSync(join(root, 'src/constructors.ts'), `/** Synthetic constructors. @module */
/** Documented class. */
export class Example {}
/** Documented derived class. */
export class Derived extends Example {}
/** Documented class expression. @class */
export const Expression = class {};
/** Documented expression with an undocumented explicit constructor. @class */
export const ExplicitExpression = class { constructor() {} };
/** Documented derived expression. @class */
export const DerivedExpression = class extends Expression {};
/** Documented class extending an expression. */
export class ExpressionDerived extends Expression {}
`);
    run(root, 'git', ['add', 'src/constructors.ts']);
    const tree = run(root, 'git', ['write-tree']);
    const head = run(root, 'git', ['rev-parse', 'HEAD']);
    for (const output of [
        run(root, 'npm', ['run', 'docs'], {success: false}),
        run(root, 'git', ['commit', '--quiet', '-m', 'test: undocumented constructors'], {success: false})
    ]) {
        for (const name of ['Example', 'Derived', 'Expression', 'ExplicitExpression',
            'DerivedExpression', 'ExpressionDerived']) {
            assert.ok(output.includes(`constructors.${name}.constructor (ConstructorSignature)`), output);
        }
    }
    assert.equal(run(root, 'git', ['write-tree']), tree);
    assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
    assert.equal(read(root, 'docs/api/api.md'), previous);
    assert.equal(existsSync(join(root, 'docs/api/constructors.md')), false);

    writeFileSync(join(root, 'src/constructors.ts'), `/** Documented constructors. @module */
/** Base class. */
export class Base {
    /** Construct an instance.
     * @param label Initial label.
     */
    constructor(label: string) { void label; }
}
/** Inherits documented construction. */
export class Derived extends Base {}
/** Documented expression. @class */
export const Expression = class {
    /** Construct an expression instance. */
    constructor() {}
};
/** Inherits external constructor signatures. */
export class ExternalDerived extends Date {}
/** Synthetic signatures owned by the standard library. @class */
export const ExternalAlias = Date;
/** Class whose constructor is not rendered. @hideconstructor */
export class Hidden {}
`);
    run(root, 'npm', ['run', 'docs']);
    commit(root);
    assert.match(read(root, 'docs/api/constructors.md'), /Construct an instance/);
    assert.match(read(root, 'docs/api/constructors.md'), /Construct an expression instance/);
    run(root, 'npm', ['run', 'docs:check']);
});

for (const tag of ['include', 'includeCode']) {
    for (const target of ['absolute', 'traversal', 'recursive']) {
        test(`rejects ${tag} with ${target} targets before expansion without changing docs or the index`, t => {
            const root = fixture(t);
            commit(root);
            const page = read(root, 'docs/api/api.md');
            const head = run(root, 'git', ['rev-parse', 'HEAD']);
            // Control the snapshot's parent so the traversal points to a real ignored working-tree file.
            mkdirSync(join(root, 'scratch'));
            writeFileSync(join(root, '.git/info/exclude'), 'private.txt\nscratch/\n');
            writeFileSync(join(root, 'private.txt'), 'Synthetic private marker: MUST_NOT_BE_PUBLISHED\n');
            const path = target === 'traversal' ? '../../../../private.txt' : join(root, 'private.txt');
            const directive = `{@${tag} ${path}}`;
            if (target === 'recursive') {
                writeFileSync(join(root, 'src/included.md'), directive + '\n');
            }
            writeFileSync(join(root, 'src/api.ts'), source(target === 'recursive'
                ? '{@include ./included.md}' : directive));
            run(root, 'git', ['add', 'src']);
            const tree = run(root, 'git', ['write-tree']);
            for (const output of [
                run(root, 'npm', ['run', 'docs'], {success: false}),
                run(root, 'git', ['commit', '--quiet', '-m', 'test: unsafe include'],
                    {success: false, env: {TMPDIR: join(root, 'scratch')}})
            ]) {
                assert.match(output, /@include(?:Code)? is disabled/);
                assert.doesNotMatch(output, /MUST_NOT_BE_PUBLISHED|does not exist/);
            }
            assert.equal(run(root, 'git', ['write-tree']), tree);
            assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
            assert.equal(read(root, 'docs/api/api.md'), page);
            assert.doesNotMatch(run(root, 'git', ['show', ':docs/api/api.md']), /MUST_NOT_BE_PUBLISHED/);
            assert.equal(read(root, 'private.txt'), 'Synthetic private marker: MUST_NOT_BE_PUBLISHED\n');
            assert.deepEqual(readdirSync(join(root, 'scratch'))
                .filter(name => name.startsWith('tower-backend-docs.')), []);
        });
    }
}

test('rejects includes in block tags before reading targets', t => {
    const root = fixture(t);
    run(root, 'npm', ['run', 'docs']);
    const page = read(root, 'docs/api/api.md');
    writeFileSync(join(root, 'src/api.ts'), source('Summary.\n * @remarks {@includeCode ./does-not-exist.txt}'));
    const output = run(root, 'npm', ['run', 'docs'], {success: false});
    assert.match(output, /@includeCode is disabled in api.greet/);
    assert.doesNotMatch(output, /does not exist/);
    assert.equal(read(root, 'docs/api/api.md'), page);
});

for (const option of ['readme', 'projectDocuments']) {
    const targets = option === 'readme'
        ? ['absolute', 'traversal', 'dependency', 'staged', 'automatic', 'missing']
        : ['absolute', 'traversal', 'dependency', 'staged', 'glob', 'children-array', 'children-object', 'missing'];
    for (const target of targets) {
        test(`rejects ${option} ${target} inputs before reading files and preserves docs and the index`, t => {
            const root = fixture(t);
            commit(root);
            const head = run(root, 'git', ['rev-parse', 'HEAD']);
            const page = read(root, 'docs/api/api.md');
            mkdirSync(join(root, 'scratch'));
            writeFileSync(join(root, '.git/info/exclude'), 'private.txt\nscratch/\nprivate-tooling/\n');
            writeFileSync(join(root, 'private.txt'), 'MUST_NOT_BE_PUBLISHED\n');
            let path = join(root, 'private.txt');
            if (target === 'traversal') {path = '../../../private.txt';}
            if (target === 'dependency') {
                // Isolate tooling so tests never write private markers into shared dependencies.
                const tooling = join(root, 'private-tooling');
                mkdirSync(tooling);
                for (const name of readdirSync(join(project, 'src/node_modules'))) {
                    symlinkSync(join(project, 'src/node_modules', name), join(tooling, name));
                }
                writeFileSync(join(tooling, 'private.txt'), 'MUST_NOT_BE_PUBLISHED\n');
                rmSync(join(root, 'src/node_modules'));
                symlinkSync(tooling, join(root, 'src/node_modules'), 'dir');
                path = 'src/node_modules/private.txt';
            }
            if (target.startsWith('children-')) {
                const children = target === 'children-array' ? [path] : {Private: path};
                writeFileSync(join(root, 'guide.md'), `---\nchildren: ${JSON.stringify(children)}\n---\nPublic guide.\n`);
                path = 'guide.md';
            } else if (target === 'staged' || target === 'glob' || target === 'automatic') {
                writeFileSync(join(root, 'README.md'), 'Staged Markdown input.\n');
                path = target === 'glob' ? '*.md' : 'README.md';
            } else if (target === 'missing') {path = 'does-not-exist.md';}
            const config = JSON.parse(read(root, 'typedoc.json'));
            if (target === 'automatic') {delete config.readme;}
            else {config[option] = option === 'readme' ? path : [path];}
            writeFileSync(join(root, 'typedoc.json'), JSON.stringify(config));
            run(root, 'git', ['add', '.']);
            const tree = run(root, 'git', ['write-tree']);
            // Audit the synchronous file-read boundary used by TypeDoc, including its ESM imports.
            // A read must fail this test even if the generator later rejects the configuration.
            const log = join(root, 'scratch/reads.log');
            const audit = join(root, 'scratch/audit.cjs');
            writeFileSync(audit, `const fs = require('node:fs');
const original = fs.readFileSync;
fs.readFileSync = function (path, ...args) {
    if (/(?:private\\.txt|guide\\.md|README\\.md|does-not-exist\\.md)$/.test(String(path))) {
        fs.appendFileSync(${JSON.stringify(log)}, String(path) + '\\n');
    }
    return original.call(this, path, ...args);
};
require('node:module').syncBuiltinESMExports();
`);
            const env = {TMPDIR: join(root, 'scratch'), NODE_OPTIONS: `--require=${audit}`};
            for (const output of [
                run(root, 'npm', ['run', 'docs'], {success: false, env}),
                run(root, 'git', ['commit', '--quiet', '-m', 'test: unsafe configured Markdown'], {success: false, env})
            ]) {
                assert.match(output, /README inputs and projectDocuments are disabled/);
                assert.doesNotMatch(output, /MUST_NOT_BE_PUBLISHED|Failed to read|could not be read|does not exist/);
            }
            assert.equal(existsSync(log), false, existsSync(log) ? readFileSync(log, 'utf8') : '');
            assert.equal(run(root, 'git', ['write-tree']), tree);
            assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
            assert.equal(read(root, 'docs/api/api.md'), page);
            assert.equal(existsSync(join(root, 'docs/api/documents')), false);
            assert.equal(read(root, 'private.txt'), 'MUST_NOT_BE_PUBLISHED\n');
            assert.deepEqual(readdirSync(join(root, 'scratch'))
                .filter(name => name.startsWith('tower-backend-docs.')), []);
        });
    }
}

for (const target of ['absolute', 'traversal', 'recursive', 'missing']) {
    test(`rejects @document with ${target} targets before reading files without changing docs or the index`, t => {
        const root = fixture(t);
        commit(root);
        const page = read(root, 'docs/api/api.md');
        const head = run(root, 'git', ['rev-parse', 'HEAD']);
        mkdirSync(join(root, 'scratch'));
        writeFileSync(join(root, '.git/info/exclude'), 'private.md\nscratch/\n');
        writeFileSync(join(root, 'private.md'), 'MUST_NOT_BE_PUBLISHED\n');
        const path = target === 'traversal' ? '../../../../private.md'
            : target === 'missing' ? './does-not-exist.md' : join(root, 'private.md');
        if (target === 'recursive') {
            writeFileSync(join(root, 'src/guide.md'), `---\nchildren:\n  - ${path}\n---\nPublic guide.\n`);
        }
        const directive = `@document ${target === 'recursive' ? './guide.md' : path}`;
        // Module and signature comments both have document-loading paths.
        writeFileSync(join(root, 'src/api.ts'), source(`Summary.\n * ${directive}`)
            .replace('Fixture API. @module', `Fixture API.\n * @module\n * ${directive}\n`));
        run(root, 'git', ['add', 'src']);
        const tree = run(root, 'git', ['write-tree']);
        for (const output of [
            run(root, 'npm', ['run', 'docs'], {success: false}),
            run(root, 'git', ['commit', '--quiet', '-m', 'test: unsafe document'],
                {success: false, env: {TMPDIR: join(root, 'scratch')}})
        ]) {
            assert.match(output, /@document is disabled in api;/);
            assert.match(output, /@document is disabled in api.greet;/);
            assert.doesNotMatch(output, /MUST_NOT_BE_PUBLISHED|Failed to read|does not exist/);
        }
        assert.equal(run(root, 'git', ['write-tree']), tree);
        assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
        assert.equal(read(root, 'docs/api/api.md'), page);
        assert.equal(existsSync(join(root, 'docs/api/api')), false);
        assert.equal(read(root, 'private.md'), 'MUST_NOT_BE_PUBLISHED\n');
        assert.deepEqual(readdirSync(join(root, 'scratch'))
            .filter(name => name.startsWith('tower-backend-docs.')), []);
    });
}

for (const target of ['traversal', 'dependency', 'image', 'reference', 'html', 'staged']) {
    test(`rejects ${target} media before copying files without changing docs or the index`, t => {
        const root = fixture(t);
        commit(root);
        const page = read(root, 'docs/api/api.md');
        const head = run(root, 'git', ['rev-parse', 'HEAD']);
        mkdirSync(join(root, 'scratch'));
        writeFileSync(join(root, '.git/info/exclude'), 'private.md\nscratch/\nprivate-tooling/\n');
        writeFileSync(join(root, 'private.md'), 'MUST_NOT_BE_PUBLISHED\n');
        let path = '../../../../private.md';
        if (target === 'dependency') {
            // Isolate installed tooling without writing to the real shared node_modules directory.
            const tooling = join(root, 'private-tooling');
            mkdirSync(tooling);
            for (const name of readdirSync(join(project, 'src/node_modules'))) {
                symlinkSync(join(project, 'src/node_modules', name), join(tooling, name));
            }
            writeFileSync(join(tooling, 'private.md'), 'MUST_NOT_BE_PUBLISHED\n');
            rmSync(join(root, 'src/node_modules'));
            symlinkSync(tooling, join(root, 'src/node_modules'), 'dir');
            path = './node_modules/private.md';
        } else if (target === 'staged') {
            writeFileSync(join(root, 'src/asset.md'), 'MUST_NOT_BE_PUBLISHED\n');
            path = './asset.md';
        }
        const link = target === 'image' ? `![Private image](${path})`
            : target === 'reference' ? `[Private note][private]\n *\n * [private]: ${path}`
                : target === 'html' ? `<img src="${path}">` : `[Private note](${path})`;
        writeFileSync(join(root, 'src/api.ts'), source(link));
        run(root, 'git', ['add', 'src']);
        const tree = run(root, 'git', ['write-tree']);
        // Traversal is relative to the staged snapshot; it need not resolve from the working tree.
        if (target === 'dependency' || target === 'staged') {
            assert.match(run(root, 'npm', ['run', 'docs'], {success: false}), /local media copying is disabled/);
        }
        const output = run(root, 'git', ['commit', '--quiet', '-m', 'test: unsafe media'],
            {success: false, env: {TMPDIR: join(root, 'scratch')}});
        assert.match(output, /local media copying is disabled/);
        assert.doesNotMatch(output, /MUST_NOT_BE_PUBLISHED/);
        assert.equal(run(root, 'git', ['write-tree']), tree);
        assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
        assert.equal(read(root, 'docs/api/api.md'), page);
        assert.equal(existsSync(join(root, 'docs/api/_media')), false);
        assert.equal(read(root, 'private.md'), 'MUST_NOT_BE_PUBLISHED\n');
        assert.deepEqual(readdirSync(join(root, 'scratch'))
            .filter(name => name.startsWith('tower-backend-docs.')), []);
    });
}

test('rejects configured Markdown inputs containing includes or media via CLI overrides', t => {
    const root = fixture(t);
    run(root, 'npm', ['run', 'docs']);
    const page = read(root, 'docs/api/api.md');
    writeFileSync(join(root, 'private.md'), 'MUST_NOT_BE_PUBLISHED\n');
    for (const [option, file] of [['--readme', 'README.md'], ['--projectDocuments', 'guide.md']]) {
        writeFileSync(join(root, file), '[Private note](./private.md)\n{@include ./private.md}\n');
        const output = run(root, 'npm', ['run', 'docs', '--', option, file], {success: false});
        assert.match(output, /README inputs and projectDocuments are disabled/);
        assert.doesNotMatch(output, /MUST_NOT_BE_PUBLISHED/);
        assert.equal(read(root, 'docs/api/api.md'), page);
        assert.equal(existsSync(join(root, 'docs/api/_media')), false);
    }
});

test('accepts links to rendered modules and external URLs without copying media', t => {
    const root = fixture(t);
    writeFileSync(join(root, 'src/api.ts'), source('[Other module](./other.ts) and [website](https://example.invalid).'));
    commit(root);
    assert.match(read(root, 'docs/api/api.md'), /\[Other module\]\([^)]*other\.md\)/);
    assert.match(read(root, 'docs/api/api.md'), /https:\/\/example\.invalid/);
    assert.equal(existsSync(join(root, 'docs/api/_media')), false);
});

test('checks fresh, missing, stale and extra pages without modifying files or the index', t => {
    const root = fixture(t);
    commit(root);
    const tree = run(root, 'git', ['write-tree']);
    run(root, 'npm', ['run', 'docs:check']);
    const page = read(root, 'docs/api/api.md');
    writeFileSync(join(root, 'docs/api/api.md'), 'Handwritten edit.\n');
    assert.match(run(root, 'npm', ['run', 'docs:check'], {success: false}), /missing or outdated/);
    assert.equal(read(root, 'docs/api/api.md'), 'Handwritten edit.\n');
    rmSync(join(root, 'docs/api/api.md'));
    run(root, 'npm', ['run', 'docs:check'], {success: false});
    assert.equal(existsSync(join(root, 'docs/api/api.md')), false);
    writeFileSync(join(root, 'docs/api/api.md'), page);
    writeFileSync(join(root, 'docs/api/extra.md'), 'Extra page.\n');
    run(root, 'npm', ['run', 'docs:check'], {success: false});
    assert.equal(read(root, 'docs/api/extra.md'), 'Extra page.\n');
    assert.equal(run(root, 'git', ['write-tree']), tree);
});

test('initial commit generates from the index and preserves unstaged and untracked source', t => {
    const root = fixture(t);
    run(root, 'git', ['add', '.']);
    const unstaged = 'export const noComment = 1;\n';
    writeFileSync(join(root, 'src/api.ts'), unstaged);
    writeFileSync(join(root, 'src/untracked.ts'), unstaged);
    run(root, 'git', ['commit', '--quiet', '-m', 'test: staged source']);
    const page = run(root, 'git', ['show', 'HEAD:docs/api/api.md']);
    assert.match(page, /Staged API documentation/);
    assert.doesNotMatch(page, /noComment/);
    assert.equal(read(root, 'src/api.ts'), unstaged);
    assert.equal(read(root, 'src/untracked.ts'), unstaged);
    assert.equal(read(root, 'docs/api/api.md'), page);
    assert.doesNotMatch(run(root, 'git', ['ls-tree', '-r', '--name-only', 'HEAD']), /untracked/);
});

for (const ignoreFile of ['.gitignore', '.git/info/exclude']) {
    test(`stages all generated pages despite ${ignoreFile} rules without adding unrelated ignored files`, t => {
        const root = fixture(t);
        commit(root);
        writeFileSync(join(root, ignoreFile), read(root, ignoreFile) + '\ndocs/api/ignored.md\nunrelated.txt\n');
        writeFileSync(join(root, 'unrelated.txt'), 'Do not commit this ignored file.\n');
        writeFileSync(join(root, 'src/ignored.ts'), source('New ignored page.'));
        writeFileSync(join(root, 'src/api.ts'), source('Updated ignored page.'));
        run(root, 'git', ['rm', 'src/other.ts']);
        commit(root);
        const page = run(root, 'git', ['show', 'HEAD:docs/api/ignored.md']);
        assert.match(page, /New ignored page/);
        assert.equal(read(root, 'docs/api/ignored.md'), page);
        assert.match(run(root, 'git', ['show', 'HEAD:docs/api/README.md']), /ignored\.md/);
        assert.match(run(root, 'git', ['show', 'HEAD:docs/api/api.md']), /Updated ignored page/);
        assert.doesNotMatch(run(root, 'git', ['ls-tree', '-r', '--name-only', 'HEAD']), /docs\/api\/other\.md|unrelated\.txt/);
        run(root, 'npm', ['run', 'docs:check']);
    });
}

test('preserves ignored untracked documentation without staging it', t => {
    const root = fixture(t);
    commit(root);
    writeFileSync(join(root, '.git/info/exclude'), 'docs/api/local.md\n');
    writeFileSync(join(root, 'docs/api/local.md'), 'Keep this ignored local page.\n');
    writeFileSync(join(root, 'src/api.ts'), source('New staged documentation.'));
    commit(root);
    assert.equal(read(root, 'docs/api/local.md'), 'Keep this ignored local page.\n');
    assert.match(run(root, 'git', ['show', 'HEAD:docs/api/api.md']), /New staged documentation/);
    assert.doesNotMatch(run(root, 'git', ['ls-tree', '-r', '--name-only', 'HEAD']), /docs\/api\/local\.md/);
});

test('undocumented staged source blocks a commit even when the working copy is fixed', t => {
    const root = fixture(t);
    commit(root);
    writeFileSync(join(root, 'src/api.ts'), '/** Fixture API. @module */\nexport const noComment = 1;\n');
    run(root, 'git', ['add', 'src/api.ts']);
    const tree = run(root, 'git', ['write-tree']);
    const head = run(root, 'git', ['rev-parse', 'HEAD']);
    const page = read(root, 'docs/api/api.md');
    const fixed = source('Working-copy-only fix.');
    writeFileSync(join(root, 'src/api.ts'), fixed);
    assert.match(run(root, 'git', ['commit', '--quiet', '-m', 'test: blocked'], {success: false}), /noComment/);
    assert.equal(run(root, 'git', ['write-tree']), tree);
    assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
    assert.equal(read(root, 'src/api.ts'), fixed);
    assert.equal(read(root, 'docs/api/api.md'), page);
});

test('preserves dirty docs and untracked pages while staging updates and page removals', t => {
    const root = fixture(t);
    writeFileSync(join(root, 'src/removed.ts'), source('Removed module.'));
    commit(root);
    writeFileSync(join(root, 'docs/api/api.md'), 'Do not overwrite this edit.\n');
    writeFileSync(join(root, 'docs/api/untracked.md'), 'Keep this untracked file.\n');
    run(root, 'git', ['rm', 'src/removed.ts']);
    writeFileSync(join(root, 'src/api.ts'), source('Updated staged documentation.'));
    run(root, 'git', ['add', 'src/api.ts']);
    run(root, 'git', ['commit', '--quiet', '-m', 'test: update and remove']);
    assert.match(run(root, 'git', ['show', 'HEAD:docs/api/api.md']), /Updated staged documentation/);
    assert.doesNotMatch(run(root, 'git', ['ls-tree', '-r', '--name-only', 'HEAD']), /docs\/api\/(removed|untracked)\.md/);
    assert.equal(read(root, 'docs/api/api.md'), 'Do not overwrite this edit.\n');
    assert.equal(read(root, 'docs/api/untracked.md'), 'Keep this untracked file.\n');
});

for (const flag of ['assume-unchanged', 'skip-worktree']) {
    test(`rejects ${flag} documentation entries without losing edits or staging stale pages`, t => {
        const root = fixture(t);
        commit(root);
        run(root, 'git', ['update-index', `--${flag}`, 'docs/api/api.md']);
        writeFileSync(join(root, 'docs/api/api.md'), 'Keep this hidden edit.\n');
        writeFileSync(join(root, 'src/api.ts'), source('Updated staged documentation.'));
        run(root, 'git', ['add', 'src/api.ts']);
        const tree = run(root, 'git', ['write-tree']);
        const head = run(root, 'git', ['rev-parse', 'HEAD']);
        const flags = run(root, 'git', ['ls-files', '-v', '--', 'docs/api']);
        assert.match(run(root, 'git', ['commit', '--quiet', '-m', 'test: flagged docs'], {success: false}),
            /git update-index --no-assume-unchanged -- <path>[\s\S]*git update-index --no-skip-worktree -- <path>/);
        assert.equal(run(root, 'git', ['write-tree']), tree);
        assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
        assert.equal(run(root, 'git', ['ls-files', '-v', '--', 'docs/api']), flags);
        assert.equal(read(root, 'docs/api/api.md'), 'Keep this hidden edit.\n');

        run(root, 'git', ['update-index', '--no-assume-unchanged', '--', 'docs/api/api.md']);
        run(root, 'git', ['update-index', '--no-skip-worktree', '--', 'docs/api/api.md']);
        run(root, 'git', ['commit', '--quiet', '-m', 'test: unflagged docs']);
        assert.match(run(root, 'git', ['show', 'HEAD:docs/api/api.md']), /Updated staged documentation/);
        assert.equal(read(root, 'docs/api/api.md'), 'Keep this hidden edit.\n');
        assert.equal(run(root, 'git', ['diff', '--cached']), '');
    });
}

test('rejects path-limited commits without changing docs or unrelated staged changes', t => {
    const root = fixture(t);
    commit(root);
    writeFileSync(join(root, 'src/api.ts'), source('Path-limited documentation.'));
    writeFileSync(join(root, 'unrelated.txt'), 'Already staged.\n');
    run(root, 'git', ['add', 'unrelated.txt']);
    const tree = run(root, 'git', ['write-tree']);
    const head = run(root, 'git', ['rev-parse', 'HEAD']);
    const page = read(root, 'docs/api/api.md');
    assert.match(run(root, 'git', ['commit', '--quiet', '-m', 'test: path-limited', '--', 'src/api.ts'],
        {success: false}), /path-limited commits/);
    assert.equal(run(root, 'git', ['write-tree']), tree);
    assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
    assert.equal(read(root, 'docs/api/api.md'), page);
    assert.equal(read(root, 'src/api.ts'), source('Path-limited documentation.'));
    assert.equal(read(root, 'unrelated.txt'), 'Already staged.\n');

    run(root, 'git', ['add', 'src/api.ts']);
    run(root, 'git', ['commit', '--quiet', '-m', 'test: staged paths']);
    assert.match(run(root, 'git', ['show', 'HEAD:docs/api/api.md']), /Path-limited documentation/);
    assert.equal(run(root, 'git', ['status', '--porcelain']), '');
});

test('supports git commit -a and an alternate index without changing the normal index', t => {
    const root = fixture(t);
    commit(root);
    writeFileSync(join(root, 'src/api.ts'), source('Commit all tracked changes.'));
    run(root, 'git', ['commit', '--quiet', '-am', 'test: commit all']);
    assert.match(run(root, 'git', ['show', 'HEAD:docs/api/api.md']), /Commit all tracked changes/);
    assert.equal(run(root, 'git', ['status', '--porcelain']), '');

    const tree = run(root, 'git', ['write-tree']);
    const env = {GIT_INDEX_FILE: join(root, '.git/alternate-index')};
    run(root, 'git', ['read-tree', 'HEAD'], {env});
    writeFileSync(join(root, 'src/api.ts'), source('Alternate index documentation.'));
    run(root, 'git', ['add', 'src/api.ts'], {env});
    run(root, 'sh', ['.githooks/pre-commit'], {env});
    assert.match(run(root, 'git', ['show', ':docs/api/api.md'], {env}), /Alternate index documentation/);
    assert.equal(run(root, 'git', ['write-tree']), tree);
});

test('rejects staged and working-tree output symlinks without touching external files or the index', t => {
    const root = fixture(t);
    const outside = mkdtempSync(join(tmpdir(), 'tower-docs-outside-'));
    t.after(() => rmSync(outside, {recursive: true, force: true}));
    mkdirSync(join(outside, 'api'));
    writeFileSync(join(outside, 'api/sentinel'), 'Keep this external file.\n');
    symlinkSync(outside, join(root, 'docs'), 'dir');
    run(root, 'git', ['add', '.']);
    const tree = run(root, 'git', ['write-tree']);
    assert.match(run(root, 'sh', ['.githooks/pre-commit'], {success: false}), /not symlinks/);
    assert.equal(run(root, 'git', ['write-tree']), tree);
    assert.equal(read(outside, 'api/sentinel'), 'Keep this external file.\n');
    // Replace only the working copy so the unsafe symlink exists solely in the index.
    rmSync(join(root, 'docs'));
    mkdirSync(join(root, 'docs'));
    assert.match(run(root, 'sh', ['.githooks/pre-commit'], {success: false}), /not symlinks/);
    assert.equal(run(root, 'git', ['write-tree']), tree);
    assert.equal(read(outside, 'api/sentinel'), 'Keep this external file.\n');
});

for (const [path, layout] of [
    ['src', 'symlink'], ['src', 'dangling symlink'], ['src', 'file'],
    ['src/node_modules', 'symlink'], ['src/node_modules', 'dangling symlink'],
    ['src/node_modules', 'file'], ['src/node_modules', 'directory']
]) {
    test(`rejects staged ${path} as a ${layout} before creating the dependency link`, t => {
        const root = fixture(t);
        const outside = mkdtempSync(join(tmpdir(), 'tower-docs-dependencies-'));
        t.after(() => rmSync(outside, {recursive: true, force: true}));
        writeFileSync(join(outside, 'sentinel'), 'Keep this external directory unchanged.\n');
        // Insert the unsafe object directly into the index, leaving working-tree source/tooling normal.
        run(root, 'git', ['add', '.']);
        if (path === 'src') {run(root, 'git', ['rm', '-r', '--cached', 'src']);}
        const target = layout === 'dangling symlink' ? join(outside, 'absent') : outside;
        const blobFile = join(outside, 'blob');
        writeFileSync(blobFile, layout.includes('symlink') ? target : 'Staged dependency content.\n');
        const blob = run(root, 'git', ['hash-object', '-w', blobFile]).trim();
        run(root, 'git', ['update-index', '--add', '--cacheinfo',
            layout.includes('symlink') ? '120000' : '100644', blob,
            layout === 'directory' ? `${path}/marker` : path]);
        rmSync(blobFile);
        const tree = run(root, 'git', ['write-tree']);
        const workingSource = read(root, 'src/api.ts');
        const dependencies = readlinkSync(join(root, 'src/node_modules'));
        assert.match(run(root, 'git', ['commit', '--quiet', '-m', 'test: unsafe staged dependencies'], {success: false}),
            path === 'src' ? /staged src must be a real directory/ : /src\/node_modules must not be staged/);
        assert.equal(run(root, 'git', ['write-tree']), tree);
        run(root, 'git', ['rev-parse', '--verify', 'HEAD'], {success: false});
        assert.equal(read(root, 'src/api.ts'), workingSource);
        assert.equal(readlinkSync(join(root, 'src/node_modules')), dependencies);
        assert.equal(existsSync(join(root, 'docs')), false);
        assert.deepEqual(readdirSync(outside), ['sentinel']);
        assert.ok(lstatSync(join(outside, 'sentinel')).isFile());
        assert.equal(read(outside, 'sentinel'), 'Keep this external directory unchanged.\n');
    });
}

for (const layout of ['source file', 'source directory', 'chain', 'internal', 'configuration',
    'source file with core.symlinks=false']) {
    test(`rejects staged ${layout} symlinks without reading ignored or unstaged targets`, t => {
        const root = fixture(t);
        commit(root);
        const page = read(root, 'docs/api/api.md');
        const head = run(root, 'git', ['rev-parse', 'HEAD']);
        mkdirSync(join(root, 'private'));
        writeFileSync(join(root, '.git/info/exclude'), 'private/\n');
        writeFileSync(join(root, 'private/api.ts'), source('Original ignored target.'));
        writeFileSync(join(root, 'private/config.json'), read(root, 'typedoc.json'));
        if (layout === 'source directory') {
            symlinkSync(join(root, 'private'), join(root, 'src/linked'), 'dir');
        } else if (layout === 'configuration') {
            rmSync(join(root, 'typedoc.json'));
            symlinkSync(join(root, 'private/config.json'), join(root, 'typedoc.json'));
        } else {
            rmSync(join(root, 'src/api.ts'));
            if (layout === 'chain') {
                symlinkSync(join(root, 'private/api.ts'), join(root, 'src/bridge'));
            }
            symlinkSync(layout === 'chain' ? './bridge' : layout === 'internal' ? './other.ts'
                : join(root, 'private/api.ts'), join(root, 'src/api.ts'));
        }
        run(root, 'git', ['add', '.']);
        if (layout === 'source file with core.symlinks=false') {
            run(root, 'git', ['config', 'core.symlinks', 'false']);
        }
        const tree = run(root, 'git', ['write-tree']);
        writeFileSync(join(root, 'private/api.ts'), source('MUST_NOT_BE_PUBLISHED ignored target edit.'));
        writeFileSync(join(root, 'src/other.ts'), source('MUST_NOT_BE_PUBLISHED unstaged target edit.'));
        const output = run(root, 'git', ['commit', '--quiet', '-m', 'test: symlink input'], {success: false});
        assert.match(output, /staged symlinks are unsupported/);
        assert.doesNotMatch(output, /MUST_NOT_BE_PUBLISHED/);
        assert.equal(run(root, 'git', ['write-tree']), tree);
        assert.equal(run(root, 'git', ['rev-parse', 'HEAD']), head);
        assert.equal(read(root, 'docs/api/api.md'), page);
        assert.match(read(root, 'private/api.ts'), /MUST_NOT_BE_PUBLISHED ignored target edit/);
        assert.match(read(root, 'src/other.ts'), /MUST_NOT_BE_PUBLISHED unstaged target edit/);
        assert.doesNotMatch(run(root, 'git', ['show', ':docs/api/api.md']), /MUST_NOT_BE_PUBLISHED/);
    });
}

test('missing tooling blocks the hook with an actionable installation command', t => {
    const root = fixture(t);
    rmSync(join(root, 'src/node_modules'));
    assert.match(run(root, 'sh', ['.githooks/pre-commit'], {success: false}), /npm --prefix src ci --include=dev/);
});
