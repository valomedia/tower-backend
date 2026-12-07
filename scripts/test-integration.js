#!/usr/bin/env node
/*
 * Copyright (c) 2026 valo.media GmbH
 * All rights reserved.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

const {spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const {setTimeout: sleep} = require('node:timers/promises');
const paths = require('../config/paths');

// The launcher owns Docker/SAM and their cleanup; this script owns only its child processes.
function start(args) {
    const child = spawn(process.execPath, args, {
        cwd: paths.project, stdio: 'inherit', detached: process.platform !== 'win32'
    });
    const finished = new Promise(resolve => {
        child.once('error', error => resolve({error}));
        child.once('close', (code, signal) => resolve({code, signal}));
    });
    return {child, finished};
}

async function wait(task, signal) {
    signal.throwIfAborted();
    let onAbort;
    try {
        return await Promise.race([task.finished, new Promise((_, reject) => {
            onAbort = () => reject(signal.reason);
            signal.addEventListener('abort', onAbort, {once: true});
        })]);
    } finally {
        signal.removeEventListener('abort', onAbort);
    }
}

function failure(name, result) {
    return result.error || new Error(`${name} exited (${result.signal || result.code})`);
}

function killGroup(task) {
    // Only kill this script's process group, never unrelated processes or Docker resources.
    if (!task.child.pid) {return;}
    try {
        if (process.platform === 'win32') {task.child.kill('SIGKILL');}
        else {process.kill(-task.child.pid, 'SIGKILL');}
    } catch (error) {
        if (error.code !== 'ESRCH') {throw error;}
    }
}

async function stop(task, timeout) {
    task.child.kill('SIGTERM');
    try {
        return await wait(task, AbortSignal.timeout(timeout));
    } catch (error) {
        killGroup(task);
        await wait(task, AbortSignal.timeout(5000));
        throw new Error('Timed out stopping integration-test process; cleanup may be incomplete', {cause: error});
    } finally {
        // Cleanup has finished (or timed out); remove any surviving build/test subprocesses too.
        killGroup(task);
    }
}

async function requireFreePorts() {
    // Starting another launcher would reset the existing development server's storage.
    for (const port of [3002, 3003, 4569, 8000]) {
        const server = net.createServer();
        await new Promise((resolve, reject) => {
            server.once('error', error => reject(new Error(
                `Port ${port} is unavailable; stop the local development server before testing`, {cause: error})));
            server.listen(port, '127.0.0.1', resolve);
        });
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}

async function ready(signal) {
    let lastError;
    try {
        while (true) {
            signal.throwIfAborted();
            try {
                const response = await fetch('http://127.0.0.1:3002/api/', {
                    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)])
                });
                const body = await response.json();
                if (response.status === 200 && body.message === 'Success' && typeof body.apiVersion === 'string') {
                    return;
                }
                lastError = new Error(`Readiness returned HTTP ${response.status}: ${JSON.stringify(body)}`);
            } catch (error) {lastError = error;}
            await sleep(1000, undefined, {signal});
        }
    } catch (error) {
        throw new Error(`Local API did not become ready: ${signal.reason || error}; last response: ${lastError}`);
    }
}

async function main() {
    const controller = new AbortController();
    const signal = controller.signal;
    const interrupt = () => controller.abort(new Error('Integration tests interrupted'));
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    let timer = setTimeout(() => controller.abort(new Error('Local server startup exceeded 8 minutes')), 480_000);
    let server, command, stopping = false;
    try {
        await requireFreePorts();
        signal.throwIfAborted();
        server = start(['scripts/local.js']);
        server.finished.then(result => {
            if (!stopping) {controller.abort(failure('Local server', result));}
        });
        await ready(signal);
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(new Error('Integration tests exceeded 7 minutes')), 420_000);

        // The local launcher has built the app and installed src's TypeScript dependency by now.
        await fs.rm(path.join(paths.project, 'build-test/integration'), {recursive: true, force: true});
        for (const args of [
            ['src/node_modules/typescript/bin/tsc', '-p', 'tsconfig.integration.json'],
            ['--test', '--test-concurrency=1', 'build-test/integration/**/*.test.js']
        ]) {
            signal.throwIfAborted();
            command = start(args);
            const result = await wait(command, signal);
            if (result.error || result.code !== 0) {throw failure(args[0], result);}
            command = undefined;
        }
        signal.throwIfAborted();
    } finally {
        clearTimeout(timer);
        stopping = true;
        try {
            if (command) {await stop(command, 5000);}
        } finally {
            try {
                if (server) {
                    // Docker cleanup can execute three successive commands, each bounded at 60 seconds.
                    const result = await stop(server, 195_000);
                    if (result.error || (result.code !== 143 && result.signal !== 'SIGTERM')) {
                        throw failure('Local server cleanup', result);
                    }
                }
            } finally {
                process.removeListener('SIGINT', interrupt);
                process.removeListener('SIGTERM', interrupt);
            }
        }
    }
    signal.throwIfAborted();
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
