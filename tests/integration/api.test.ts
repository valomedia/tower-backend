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
import {randomUUID} from 'node:crypto';
import {describe, test} from 'node:test';
import {
    assertToken, assertUuid, browserOrigin, client, eventually, origin,
    type User, type UserToken
} from './http';
import {VOUCHER_REDEMPTION_DAYS} from "../../src/vouchers";

const assistant = 'integration.alice';
const staff = {assistant};

// The assistance queue is global; keep scenarios serial and run against fresh launcher-owned storage.
describe('local development stack', {concurrency: false}, () => {
    test('serves metadata at the root and /api, and handles credentialed CORS preflight', {timeout: 120_000}, async t => {
        for (const route of ['/', '/api/']) {
            const response = await fetch(`${origin}${route}`, {
                headers: {origin: browserOrigin},
                signal: AbortSignal.any([t.signal, AbortSignal.timeout(60_000)])
            });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('access-control-allow-origin'), browserOrigin);
            assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
            const body = await response.json() as {
                message: string; apiVersion: string; sourceUrl: string;
                voucherTypes: {name: string; minutes: number; validityDays: number}[];
                openingHours: {time: string; status: string; schedule: Record<string, string>; description: string};
            };
            assert.equal(body.message, 'Success');
            assert.match(body.apiVersion, /^\d+\.\d+$/);
            assert.equal(body.sourceUrl, 'https://github.com/valomedia/tower-backend');
            const presets = process.env.VOUCHER_TYPES;
            assert.deepEqual(body.voucherTypes, presets ? presets.split(',').map(entry => {
                const match = /^([^"',]+)_(\d+)m_(\d+)d$/.exec(entry);
                assert.ok(match, 'VOUCHER_TYPES must use NAME_<minutes>m_<days>d notation');
                return {name: match[1], minutes: Number(match[2]), validityDays: Number(match[3])};
            }) : []);
            assert.match(body.openingHours.time, /^\d{2}:\d{2}$/);
            assert.ok(['open', 'closed'].includes(body.openingHours.status));
            assert.equal(typeof body.openingHours.schedule, 'object');
            assert.equal(typeof body.openingHours.description, 'string');
        }
        const preflight = await fetch(`${origin}/api/beginAssistance`, {
            method: 'OPTIONS',
            headers: {
                origin: browserOrigin,
                'access-control-request-method': 'POST',
                'access-control-request-headers': 'authorization,content-type'
            },
            signal: AbortSignal.any([t.signal, AbortSignal.timeout(60_000)])
        });
        await preflight.text();
        assert.equal(preflight.status, 200);
        assert.equal(preflight.headers.get('access-control-allow-origin'), browserOrigin);
        assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
        assert.equal(preflight.headers.get('access-control-allow-headers'), 'authorization,content-type');
        assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /POST/);
    });

    test('protects staff routes and passes the Basic principal to the handler', {timeout: 180_000}, async t => {
        for (const [route, method] of [
            ['/assistanceToken', 'GET'], ['/offerAssistance', 'GET'], ['/beginAssistance', 'POST'],
            ['/endAssistance', 'POST'], ['/createImageUploadUrl', 'POST'], ['/createImageDownloadUrl', 'POST'],
            ['/createVouchers', 'POST']
        ]) {
            const response = await fetch(`${origin}/api${route}`, {
                method, headers: {origin: browserOrigin},
                signal: AbortSignal.any([t.signal, AbortSignal.timeout(60_000)])
            });
            await response.text();
            assert.equal(response.status, 401, route);
            assert.equal(response.headers.get('www-authenticate'), 'Basic');
            assert.equal(response.headers.get('access-control-allow-origin'), browserOrigin);
            assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
        }
        // SAM CLI 1.171.0 turns authorizer 'Unauthorized' rejections into 502, not API Gateway's 401.
        // Malformed-token rejection is covered in src/local.test.ts instead of accepting 5xx here.
        const api = client(t.signal);
        const {userToken} = await api<{userToken: UserToken}>('/assistanceToken', undefined, staff);
        assertToken(userToken, assistant, 'voip');
    });

    test('persists registration and profile replacement, and rejects invalid profiles', {timeout: 180_000}, async t => {
        const api = client(t.signal);
        const profile = {
            firstName: 'Ada', lastName: 'Integration', email: `${randomUUID()}@example.test`,
            gender: 'X', birthdate: '1990-05-15', phone: '+49123456789'
        };
        const {userId} = await api<{userId: string}>('/registerUser', profile);
        assertUuid(userId);
        const user = await eventually(async () => {
            // A newly written profile may not be visible to an eventually consistent read yet.
            const {user} = await api<{user?: User}>('/getUser', {userId}, {status: [200, 404]});
            assert.ok(user, 'The registered profile is not visible yet');
            assert.match(user.communicationUserId, /^8:acs:local-/);
            assert.deepEqual(user, {...profile, username: `user_${userId}`, communicationUserId: user.communicationUserId});
            return user;
        }, t.signal);

        assert.deepEqual(await api('/updateUser', {userId, firstName: 'Grace'}), {});
        await eventually(async () => {
            const result = await api<{user: User}>('/getUser', {userId});
            assert.deepEqual(result.user, {
                username: user.username, communicationUserId: user.communicationUserId, firstName: 'Grace'
            });
        }, t.signal);
        assert.deepEqual(await api('/registerUser', {email: 'invalid'}, {status: 400}), {error: 'Invalid email address'});
        assert.deepEqual(await api('/updateUser', {userId, email: 'invalid'}, {status: 400}), {error: 'Invalid email address'});
        for (const route of ['/getUser', '/updateUser']) {
            assert.deepEqual(await api(route, {}, {status: 400}), {error: 'Need parameter: userId'});
            assert.deepEqual(await api(route, {userId: randomUUID()}, {status: 404}), {error: 'User not found'});
        }
    });

    test('queues, accepts and ends a call scoped to the authenticated assistant', {timeout: 180_000}, async t => {
        const api = client(t.signal);
        assert.deepEqual(await api('/offerAssistance', undefined, staff), {});
        assert.deepEqual(await api('/beginAssistance', {}, {...staff, status: 404}), {message: 'No meeting found'});
        const {userId} = await api<{userId: string}>('/registerUser', {firstName: 'Caller'});
        const {userToken, keepaliveInterval} = await api<{userToken: UserToken; keepaliveInterval: number}>(
            '/requestAssistance', {userId});
        assertToken(userToken, `user_${userId}`, 'voip.join');
        assert.equal(keepaliveInterval, 10);

        // Renew between cold SAM invocations to stay within the queue's 30-second TTL.
        // Never overlap a renewal with begin/cancel: it could recreate a removed request.
        await api('/awaitAssistance', {userId});
        const offered = await eventually(async () => {
            const result = await api<{assistanceRequest?: {user: {username: string}; startDateTime: string}}>(
                '/offerAssistance', undefined, staff);
            assert.equal(result.assistanceRequest?.user.username, `user_${userId}`);
            assert.ok(result.assistanceRequest);
            return result.assistanceRequest;
        }, t.signal);
        assert.deepEqual(await api('/awaitAssistance', {userId}), {position: 0});
        const {meeting, assistanceRequest} = await api<{
            meeting: string; assistanceRequest: {user: User; startDateTime: string}
        }>('/beginAssistance', {}, staff);
        assertUuid(meeting);
        assert.deepEqual(assistanceRequest.user, userToken.user);
        assert.equal(assistanceRequest.user.firstName, 'Caller');
        assert.equal(assistanceRequest.startDateTime, offered.startDateTime);

        await eventually(async () => assert.deepEqual(await api('/offerAssistance', undefined, staff), {}), t.signal);
        assert.deepEqual(await api('/awaitAssistance', {userId}, {status: 404}), {message: 'Assistance request not found'});
        assert.deepEqual(await api('/endAssistance', {meeting}, {assistant: 'integration.bob', status: 404}),
            {message: 'Open meeting not found'});
        assert.deepEqual(await api('/endAssistance', {meeting, nonBillable: true}, staff), {});
        assert.deepEqual(await api('/endAssistance', {meeting}, {...staff, status: 404}), {message: 'Open meeting not found'});
    });

    test('cancels a request from an unregistered caller and validates assistance input', {timeout: 180_000}, async t => {
        const api = client(t.signal);
        const userId = randomUUID();
        const {userToken} = await api<{userToken: UserToken}>('/requestAssistance', {userId});
        assertToken(userToken, `user_${userId}`, 'voip.join');
        assert.deepEqual(await api('/cancelAssistance', {userId}), {});
        assert.deepEqual(await api('/cancelAssistance', {userId}, {status: 404}), {message: 'Assistance request not found'});
        assert.deepEqual(await api('/awaitAssistance', {userId}, {status: 404}), {message: 'Assistance request not found'});
        await eventually(async () => assert.deepEqual(await api('/offerAssistance', undefined, staff), {}), t.signal);
        for (const route of ['/requestAssistance', '/awaitAssistance', '/cancelAssistance']) {
            assert.deepEqual(await api(route, {userId: 'invalid'}, {status: 400}), {error: 'Need parameter: userId'});
        }
        assert.deepEqual(await api('/endAssistance', {}, {...staff, status: 400}), {error: 'Need parameter: meeting'});
        assert.deepEqual(await api('/endAssistance', {meeting: randomUUID(), nonBillable: 'true'}, {...staff, status: 400}),
            {error: 'Parameter nonBillable must be a boolean'});
    });

    test('creates custom vouchers and redeems each only once, including competing callers', {timeout: 180_000}, async t => {
        const api = client(t.signal);
        const terms = {name: 'Custom integration voucher', minutes: 17, validityDays: 7};
        const beforeCreation = Date.now();
        const {codes, expiresOn} = await api<{codes: string[]; expiresOn: string}>(
            '/createVouchers', {...terms, quantity: 2}, staff);
        const day = 86_400_000;
        assert.equal(codes.length, 2);
        assert.equal(new Set(codes).size, 2);
        for (const code of codes) {assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);}
        assert.ok(Date.parse(expiresOn) >= beforeCreation - 1000 + VOUCHER_REDEMPTION_DAYS * day);
        assert.ok(Date.parse(expiresOn) <= Date.now() + VOUCHER_REDEMPTION_DAYS * day);
        const userId = randomUUID();
        const beforeRedemption = Date.now();
        const redeemed = await api<{name: string; minutes: number; validUntil: string}>(
            '/redeemVoucher', {userId, code: codes[0]});
        assert.equal(redeemed.name, terms.name);
        assert.equal(redeemed.minutes, terms.minutes);
        assert.ok(Date.parse(redeemed.validUntil) >= beforeRedemption - 1000 + 7 * day);
        assert.ok(Date.parse(redeemed.validUntil) <= Date.now() + 7 * day);
        for (const caller of [userId, randomUUID()]) {
            assert.deepEqual(await api('/redeemVoucher', {userId: caller, code: codes[0]}, {status: 404}),
                {message: 'Redeemable voucher not found'});
        }
        const competitors = await Promise.all([userId, randomUUID()].map(caller =>
            api('/redeemVoucher', {userId: caller, code: codes[1]}, {status: [200, 404]})));
        assert.equal(competitors.filter(result => result.name === terms.name).length, 1);
        assert.equal(competitors.filter(result => result.message === 'Redeemable voucher not found').length, 1);
        assert.deepEqual(await api('/redeemVoucher', {userId, code: 'invalid'}, {status: 400}),
            {error: 'Need valid userId and voucher code'});
        await api('/createVouchers', {...terms, quantity: 0}, {...staff, status: 400});
    });

    test('uploads and downloads the same image bytes using the returned presigned URLs', {timeout: 180_000}, async t => {
        const api = client(t.signal);
        const {uploadUrl, key, expiresOn} = await api<{uploadUrl: string; key: string; expiresOn: string}>(
            '/createImageUploadUrl', {}, staff);
        assert.match(key, /^\d{8}\.jpeg$/);
        assert.ok(Date.parse(expiresOn) > Date.now());
        // Follow URLs verbatim, but fail before contacting anything other than local S3Mock.
        assert.equal(new URL(uploadUrl).origin, 'http://127.0.0.1:4569');
        const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0xff, 0xd9]);
        const upload = await fetch(uploadUrl, {
            method: 'PUT', headers: {'content-type': 'image/jpeg'}, body: image,
            signal: AbortSignal.any([t.signal, AbortSignal.timeout(60_000)])
        });
        assert.equal(upload.status, 200, await upload.text());
        const {downloadUrl} = await api<{downloadUrl: string}>('/createImageDownloadUrl', {key}, staff);
        assert.equal(new URL(downloadUrl).origin, 'http://127.0.0.1:4569');
        const download = await fetch(downloadUrl, {signal: AbortSignal.any([t.signal, AbortSignal.timeout(60_000)])});
        assert.equal(download.status, 200);
        assert.equal(download.headers.get('content-type'), 'image/jpeg');
        assert.deepEqual(Buffer.from(await download.arrayBuffer()), image);
        assert.deepEqual(await api('/createImageDownloadUrl', {}, {...staff, status: 400}), {error: 'Need parameter: key'});
    });
});
