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

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {client, eventually} from './http';

for (const status of [400, 401, 404, 500]) {
    test(`polling fails immediately on unexpected HTTP ${status}`, {timeout: 5000}, async t => {
        let calls = 0;
        const request = t.mock.method(globalThis, 'fetch', async () => ++calls === 1
            ? Response.json({error: 'Unexpected failure'}, {status})
            : Response.json({}));
        const api = client(t.signal);
        await assert.rejects(eventually(() => api('/getUser', {}), t.signal), new RegExp(`HTTP ${status}`));
        assert.equal(request.mock.callCount(), 1);
    });
}

test('polling fails immediately on unexpected content types', {timeout: 5000}, async t => {
    let calls = 0;
    const request = t.mock.method(globalThis, 'fetch', async () => ++calls === 1
        ? new Response('{}', {headers: {'content-type': 'text/plain'}})
        : Response.json({}));
    const api = client(t.signal);
    await assert.rejects(eventually(() => api('/getUser', {}), t.signal), /expected JSON content-type/);
    assert.equal(request.mock.callCount(), 1);
});

test('polling fails immediately on invalid JSON', {timeout: 5000}, async t => {
    let calls = 0;
    const request = t.mock.method(globalThis, 'fetch', async () => ++calls === 1
        ? new Response('{', {headers: {'content-type': 'application/json'}})
        : Response.json({}));
    const api = client(t.signal);
    await assert.rejects(eventually(() => api('/getUser', {}), t.signal), SyntaxError);
    assert.equal(request.mock.callCount(), 1);
});

test('polling retries state assertions until reads converge', {timeout: 5000}, async t => {
    let calls = 0;
    const request = t.mock.method(globalThis, 'fetch', async () => Response.json({name: ++calls === 1 ? 'Ada' : 'Grace'}));
    const api = client(t.signal);
    const result = await eventually(async () => {
        const user = await api('/getUser', {});
        assert.equal(user.name, 'Grace');
        return user;
    }, t.signal);
    assert.deepEqual(result, {name: 'Grace'});
    assert.equal(request.mock.callCount(), 2);
});

test('polling allows an explicitly expected temporary 404 but still rejects a 500', {timeout: 5000}, async t => {
    let calls = 0;
    const request = t.mock.method(globalThis, 'fetch', async () => ++calls === 1
        ? Response.json({error: 'User not found'}, {status: 404})
        : Response.json({user: {name: 'Ada'}}));
    const api = client(t.signal);
    const readUser = () => eventually(async () => {
        const {user} = await api('/getUser', {}, {status: [200, 404]});
        assert.ok(user);
        return user;
    }, t.signal);
    assert.deepEqual(await readUser(), {name: 'Ada'});
    assert.equal(request.mock.callCount(), 2);

    request.mock.mockImplementation(async () => Response.json({error: 'Unexpected failure'}, {status: 500}));
    await assert.rejects(readUser(), /HTTP 500/);
    assert.equal(request.mock.callCount(), 3);
});
