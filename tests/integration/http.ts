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

import assert, {AssertionError} from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';

// Fixed to the disposable local server: never allow these tests to target a deployment.
export const origin = 'http://127.0.0.1:3002';
export const browserOrigin = 'http://localhost:3000';
export const authorization = (username = 'integration.alice') =>
    `Basic ${Buffer.from(`${username}:local-password`).toString('base64')}`;

interface Options {
    assistant?: string;
    status?: number | number[];
}

export function client(signal: AbortSignal) {
    return async <T = Record<string, unknown>>(route: string, body?: unknown, options: Options = {}): Promise<T> => {
        const method = body === undefined ? 'GET' : 'POST';
        const response = await fetch(`${origin}/api${route}`, {
            method,
            headers: {
                'content-type': 'application/json',
                ...(options.assistant && {authorization: authorization(options.assistant)})
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)])
        });
        const text = await response.text();
        const statuses = Array.isArray(options.status) ? options.status : [options.status ?? 200];
        // Protocol failures must not be retried by eventually(), which retries state assertions.
        if (!statuses.includes(response.status)) {
            throw new Error(`${method} ${route}: HTTP ${response.status}, expected ${statuses.join(' or ')}: ${text}`);
        }
        const contentType = response.headers.get('content-type') ?? '';
        if (!/^application\/json\b/.test(contentType)) {
            throw new Error(`${method} ${route}: expected JSON content-type, received ${contentType}: ${text}`);
        }
        return JSON.parse(text) as T;
    };
}

// Retry read assertions for DynamoDB's eventually consistent reads/indexes, never mutations.
export async function eventually<T>(check: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const deadline = Date.now() + 15_000;
    while (true) {
        signal.throwIfAborted();
        try {return await check();}
        catch (error) {
            if (!(error instanceof AssertionError) || Date.now() >= deadline) {throw error;}
        }
        await sleep(250, undefined, {signal});
    }
}

export interface User {
    username: string;
    communicationUserId: string;
    firstName?: string;
    lastName?: string;
    email?: string;
    gender?: string;
    birthdate?: string;
    phone?: string;
}

export interface UserToken {
    user: User;
    token: string;
    expiresOn: string;
}

export function assertUuid(value: string) {
    assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
}

export function assertToken(token: UserToken, username: string, scope: string) {
    assert.equal(token.user.username, username);
    assert.match(token.user.communicationUserId, /^8:acs:local-/);
    const payload = JSON.parse(Buffer.from(token.token.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(payload.towerLocal, true);
    assert.equal(payload.sub, token.user.communicationUserId);
    assert.deepEqual(payload.scp, [scope]);
    assert.equal(Date.parse(token.expiresOn), payload.exp * 1000);
    assert.ok(Date.parse(token.expiresOn) > Date.now());
}
