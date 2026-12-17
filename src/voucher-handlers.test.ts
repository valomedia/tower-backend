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

import test from 'node:test';
import assert from 'node:assert/strict';
import {DynamoDBClient, GetItemCommand, TransactWriteItemsCommand, UpdateItemCommand} from '@aws-sdk/client-dynamodb';
import * as vouchers from './vouchers';
import {VOUCHER_REDEMPTION_DAYS} from "./vouchers";

Object.assign(process.env, {
    AWS_REGION: 'eu-central-1', VOUCHERS_TABLE_NAME: 'Vouchers',
    VOUCHER_TYPES: ' MINI voucher _20m_30d,Grüße 日本 🎟_50m_30d,POWER=custom_100m_30d',
    COMMUNICATION_SERVICES_ENDPOINT: 'https://example.communication.azure.com',
    COMMUNICATION_SERVICES_ACCESSKEY: 'unused-test-key',
    EXTRA_HOURS: '', HOLIDAYS: '', HOURS_DESCRIPTION: ''
});
const handlers = import('./handlers.js');
const userId = '550E8400-E29B-41D4-A716-446655440000';
const code = 'ABCD-2345';
const terms = {name: ' Custom voucher ', minutes: 17, validityDays: 7};
const now = Date.parse('2026-06-12T12:00:00.000Z');
const second = now / 1000;
const day = 86_400;
const stored = {
    Code: {S: code}, Name: {S: terms.name}, Minutes: {N: '17'}, ValidityDays: {N: '7'},
    CreatedAt: {S: new Date(now).toISOString()}, TTL: {N: `${second + VOUCHER_REDEMPTION_DAYS * day}`}
};
const call = async (handler: any, body: unknown) => handler({body: JSON.stringify(body)}, {}, () => {});
const collision = () => Object.assign(new Error('collision'), {
    name: 'TransactionCanceledException', CancellationReasons: [{Code: 'ConditionalCheckFailed'}, {Code: 'None'}]
});

test('index advertises presets parsed at handler load without reparsing or accessing the database', async t => {
    const {indexHandler} = await handlers;
    t.mock.method(DynamoDBClient.prototype, 'send', async () => {throw new Error('Unexpected database access');});
    const parse = t.mock.method(vouchers, 'parseVoucherTypes');
    const types = [
        {name: ' MINI voucher ', minutes: 20, validityDays: 30},
        {name: 'Grüße 日本 🎟', minutes: 50, validityDays: 30},
        {name: 'POWER=custom', minutes: 100, validityDays: 30}
    ];
    const original = process.env.VOUCHER_TYPES;
    try {
        for (const value of [original, 'CUSTOM_17m_7d', '', undefined]) {
            if (value === undefined) {delete process.env.VOUCHER_TYPES;}
            else {process.env.VOUCHER_TYPES = value;}
            const result = await call(indexHandler, {});
            assert.deepEqual(JSON.parse(result.body).voucherTypes, types);
        }
        assert.equal(parse.mock.callCount(), 0);
    } finally {
        if (original === undefined) {delete process.env.VOUCHER_TYPES;}
        else {process.env.VOUCHER_TYPES = original;}
    }
});

test('creation stores a unique atomic batch with custom terms and fixed expiry', async t => {
    const {createVouchersHandler} = await handlers;
    t.mock.timers.enable({apis: ['Date'], now});
    const send = t.mock.method(DynamoDBClient.prototype, 'send', async (command: any) => {
        assert.ok(command instanceof TransactWriteItemsCommand);
        assert.match(command.input.ClientRequestToken!, /^[0-9a-f-]{36}$/);
        const puts = command.input.TransactItems!;
        assert.equal(puts.length, 100);
        for (const {Put} of puts) {
            assert.equal(Put?.TableName, 'Vouchers');
            assert.equal(Put?.ConditionExpression, 'attribute_not_exists(Code)');
            assert.ok(vouchers.isVoucherCode(Put?.Item?.Code.S));
            assert.equal(Put?.Item?.Username, undefined);
            assert.equal(Put?.Item?.ValidUntil, undefined);
            assert.deepEqual(Put?.Item, {...stored, Code: Put?.Item?.Code});
        }
        return {};
    });
    const result = await call(createVouchersHandler, {...terms, quantity: 100});
    assert.equal(result.statusCode, 200);
    const body = JSON.parse(result.body);
    assert.equal(body.codes.length, 100);
    assert.equal(new Set(body.codes).size, 100);
    assert.equal(body.expiresOn, new Date(now + VOUCHER_REDEMPTION_DAYS * day * 1000).toISOString());
    assert.equal(send.mock.callCount(), 1);
});

test('creation validates requests before database access', async t => {
    const {createVouchersHandler} = await handlers;
    const send = t.mock.method(DynamoDBClient.prototype, 'send', async () => {throw new Error('Unexpected write');});
    for (const body of [undefined, null, [], 'invalid', {},
        ...[undefined, 0, -1, 1.5, 101, '2', null].map(quantity => ({...terms, quantity})),
        {quantity: 1, ...terms, minutes: 0}, {quantity: 1, ...terms, validityDays: 0},
        {quantity: 1, ...terms, name: ''}, {quantity: 1, ...terms, validityDays: Number.MAX_SAFE_INTEGER}
    ]) {
        assert.equal((await call(createVouchersHandler, body)).statusCode, 400);
    }
    assert.equal(send.mock.callCount(), 0);
});

test('creation retries confirmed code collisions without overwriting existing vouchers', async t => {
    const {createVouchersHandler} = await handlers;
    const commands: TransactWriteItemsCommand[] = [];
    t.mock.method(DynamoDBClient.prototype, 'send', async (command: any) => {
        commands.push(command);
        if (commands.length === 1) {throw collision();}
        return {};
    });
    assert.equal((await call(createVouchersHandler, {...terms, quantity: 2})).statusCode, 200);
    assert.equal(commands.length, 2);
    assert.notEqual(commands[0].input.ClientRequestToken, commands[1].input.ClientRequestToken);
    assert.notDeepEqual(commands[0].input.TransactItems, commands[1].input.TransactItems);
});

test('creation retries duplicate generated codes before sending a transaction', async t => {
    const {createVouchersHandler} = await handlers;
    const codes = [code, code, code, 'EFGH-6789'];
    t.mock.method(vouchers, 'generateVoucherCode', () => codes.shift()!);
    const send = t.mock.method(DynamoDBClient.prototype, 'send', async () => ({}));
    const result = await call(createVouchersHandler, {...terms, quantity: 2});
    assert.equal(result.statusCode, 200);
    assert.deepEqual(JSON.parse(result.body).codes, [code, 'EFGH-6789']);
    assert.equal(send.mock.callCount(), 1);
});

test('creation bounds both stored and generated collision retries', async t => {
    const {createVouchersHandler} = await handlers;
    const send = t.mock.method(DynamoDBClient.prototype, 'send', async () => {throw collision();});
    await assert.rejects(call(createVouchersHandler, {...terms, quantity: 1}), /Unable to allocate/);
    assert.equal(send.mock.callCount(), 5);
    t.mock.method(vouchers, 'generateVoucherCode', () => code);
    await assert.rejects(call(createVouchersHandler, {...terms, quantity: 2}), /Unable to allocate/);
    assert.equal(send.mock.callCount(), 5);
});

test('creation does not replace a batch after an uncertain write or non-collision transaction error', async t => {
    const {createVouchersHandler} = await handlers;
    for (const err of [new Error('network'),
        Object.assign(collision(), {CancellationReasons: [{Code: 'TransactionConflict'}]}),
        Object.assign(collision(), {CancellationReasons: [{Code: 'ConditionalCheckFailed'}, {Code: 'ThrottlingError'}]}),
        Object.assign(collision(), {CancellationReasons: undefined})
    ]) {
        const send = t.mock.method(DynamoDBClient.prototype, 'send', async () => {throw err;});
        await assert.rejects(call(createVouchersHandler, {...terms, quantity: 1}), error => error === err);
        assert.equal(send.mock.callCount(), 1);
        send.mock.restore();
    }
});

test('redemption conditionally stores the username and resets TTL to the validity end', async t => {
    const {redeemVoucherHandler} = await handlers;
    t.mock.timers.enable({apis: ['Date'], now});
    const validUntil = new Date(now + 7 * day * 1000).toISOString();
    const issuedEarlier = {...stored, CreatedAt: {S: new Date(now - 30 * day * 1000).toISOString()},
        TTL: {N: `${second + 700 * day}`}};
    let update: UpdateItemCommand | undefined;
    const send = t.mock.method(DynamoDBClient.prototype, 'send', async (command: any) => {
        assert.equal(command.input.TableName, 'Vouchers');
        assert.deepEqual(command.input.Key, {Code: {S: code}});
        if (command instanceof GetItemCommand) {
            assert.equal(command.input.ConsistentRead, true);
            return {Item: issuedEarlier};
        }
        assert.ok(command instanceof UpdateItemCommand);
        update = command;
        return {Attributes: {...stored, Username: {S: `user_${userId.toLowerCase()}`}, ValidUntil: {S: validUntil}}};
    });
    const result = await call(redeemVoucherHandler, {userId, code});
    assert.equal(result.statusCode, 200);
    assert.deepEqual(JSON.parse(result.body), {name: terms.name, minutes: 17, validUntil});
    assert.equal(send.mock.callCount(), 2);
    assert.equal(update?.input.ConditionExpression, 'attribute_exists(Code) AND ((attribute_not_exists(Username) '
        + 'AND attribute_not_exists(ValidUntil) AND #ttl > :now AND ValidityDays = :validityDays) '
        + 'OR RedemptionAttempt = :attempt)');
    assert.equal(update?.input.UpdateExpression,
        'SET Username = :username, ValidUntil = :validUntil, #ttl = :ttl, RedemptionAttempt = :attempt');
    assert.deepEqual(update?.input.ExpressionAttributeNames, {'#ttl': 'TTL'});
    const attempt = update?.input.ExpressionAttributeValues?.[':attempt'];
    assert.match(attempt?.S || '', /^[0-9a-f-]{36}$/);
    assert.deepEqual(update?.input.ExpressionAttributeValues, {
        ':attempt': attempt, ':username': {S: `user_${userId.toLowerCase()}`}, ':validUntil': {S: validUntil},
        ':ttl': {N: `${second + 7 * day}`}, ':now': {N: `${second}`}, ':validityDays': {N: '7'}
    });
    assert.equal(update?.input.ReturnValues, 'ALL_NEW');
});

test('SDK retries a committed redemption after response loss without treating it as a second redemption', async t => {
    const {redeemVoucherHandler} = await handlers;
    let item: any = {...stored, TTL: {N: `${Math.floor(Date.now() / 1000) + VOUCHER_REDEMPTION_DAYS * day}`}};
    let updates = 0;
    let firstAttempt: string | undefined;
    const client = new DynamoDBClient({
        region: 'eu-central-1', credentials: {accessKeyId: 'local', secretAccessKey: 'local'}, maxAttempts: 2,
        requestHandler: {handle: async (request: any) => {
            const input = JSON.parse(Buffer.from(request.body).toString('utf8'));
            let body;
            if (request.headers['x-amz-target'].endsWith('.GetItem')) {
                body = {Item: item};
            } else {
                updates++;
                const values = input.ExpressionAttributeValues;
                assert.match(input.ConditionExpression, /OR RedemptionAttempt = :attempt/);
                if (updates === 1) {
                    firstAttempt = values[':attempt'].S;
                    item = {...item, Username: values[':username'], ValidUntil: values[':validUntil'],
                        TTL: values[':ttl'], RedemptionAttempt: values[':attempt']};
                    // Simulate a service commit followed by transport failure before the response reaches the SDK.
                    throw Object.assign(new Error('response lost'), {name: 'TimeoutError'});
                }
                assert.equal(values[':attempt'].S, firstAttempt);
                assert.deepEqual(values[':ttl'], item.TTL);
                assert.deepEqual(values[':validUntil'], item.ValidUntil);
                body = {Attributes: item};
            }
            return {response: {statusCode: 200, headers: {'content-type': 'application/x-amz-json-1.0'},
                body: Buffer.from(JSON.stringify(body))}};
        }}
    });
    const send: (command: any) => Promise<any> = DynamoDBClient.prototype.send;
    t.mock.method(DynamoDBClient.prototype, 'send', function (command: any) {
        return send.call(client, command);
    });
    try {
        const result = await call(redeemVoucherHandler, {userId, code});
        assert.equal(result.statusCode, 200);
        assert.equal(updates, 2);
        assert.deepEqual(JSON.parse(result.body), {name: terms.name, minutes: 17, validUntil: item.ValidUntil.S});
        assert.equal((await call(redeemVoucherHandler, {userId, code})).statusCode, 404);
        assert.equal(updates, 2);
    } finally {
        client.destroy();
    }
});

test('redemption rejects missing, expired and already redeemed rows even before TTL cleanup', async t => {
    const {redeemVoucherHandler} = await handlers;
    t.mock.timers.enable({apis: ['Date'], now});
    for (const Item of [undefined, {...stored, TTL: {N: `${second - 1}`}}, {...stored, TTL: {N: `${second}`}},
        {...stored, Username: {S: 'user_someone'}}, {...stored, ValidUntil: {S: '2026-07-12T12:00:00.000Z'}}
    ]) {
        const send = t.mock.method(DynamoDBClient.prototype, 'send', async () => ({Item}));
        const result = await call(redeemVoucherHandler, {userId, code});
        assert.equal(result.statusCode, 404);
        assert.deepEqual(JSON.parse(result.body), {message: 'Redeemable voucher not found'});
        assert.equal(send.mock.callCount(), 1);
        send.mock.restore();
    }
});

test('redemption rejects invalid input before database access', async t => {
    const {redeemVoucherHandler} = await handlers;
    const send = t.mock.method(DynamoDBClient.prototype, 'send', async () => {throw new Error('Unexpected read');});
    for (const body of [null, [], {}, {userId}, {code}, {userId: 'invalid', code},
        {userId, code: 'ABCI-2345'}, {userId, code: `${code}\n`}, {userId, code: code.toLowerCase()}
    ]) {
        assert.equal((await call(redeemVoucherHandler, body)).statusCode, 400);
    }
    assert.equal(send.mock.callCount(), 0);
});

test('redemption maps a lost race to 404 but propagates database failures', async t => {
    const {redeemVoucherHandler} = await handlers;
    t.mock.timers.enable({apis: ['Date'], now});
    for (const err of [Object.assign(new Error('race'), {name: 'ConditionalCheckFailedException'}), new Error('offline')]) {
        const send = t.mock.method(DynamoDBClient.prototype, 'send', async (command: any) => {
            if (command instanceof GetItemCommand) {return {Item: stored};}
            throw err;
        });
        if (err.name === 'ConditionalCheckFailedException') {
            assert.equal((await call(redeemVoucherHandler, {userId, code})).statusCode, 404);
        } else {
            await assert.rejects(call(redeemVoucherHandler, {userId, code}), error => error === err);
        }
        send.mock.restore();
    }
    t.mock.method(DynamoDBClient.prototype, 'send', async () => {throw new Error('read failed');});
    await assert.rejects(call(redeemVoucherHandler, {userId, code}), /read failed/);
});
