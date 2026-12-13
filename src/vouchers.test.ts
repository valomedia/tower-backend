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
import {
    generateVoucherCode, isVoucherCode, isVoucherType, parseVoucherTypes, SECONDS_PER_DAY, VOUCHER_REDEMPTION_DAYS
} from './vouchers';

const preset = {name: 'MINI', minutes: 20, validityDays: 30};

test('voucher presets default to empty and parse names and terms in order', () => {
    for (const value of [undefined, '', ' \n\t']) {assert.deepEqual(parseVoucherTypes(value), []);}
    const types = [preset, {name: 'BASIC', minutes: 50, validityDays: 30}, {name: 'POWER', minutes: 100, validityDays: 30}];
    assert.deepEqual(parseVoucherTypes('MINI_20m_30d,BASIC_50m_30d,POWER_100m_30d'), types);
    assert.deepEqual(parseVoucherTypes(' MINI_20m_30d, BASIC_50m_30d,\nPOWER_100m_30d '), types);
    assert.deepEqual(parseVoucherTypes('custom_20m-2_17m_7d'), [{name: 'custom_20m-2', minutes: 17, validityDays: 7}]);
    assert.deepEqual(parseVoucherTypes(`${'x'.repeat(256)}_${Number.MAX_SAFE_INTEGER}m_1d`),
        [{name: 'x'.repeat(256), minutes: Number.MAX_SAFE_INTEGER, validityDays: 1}]);
});

test('voucher presets reject malformed notation and invalid terms', () => {
    for (const value of ['[]', JSON.stringify([preset]), 'invalid', ',MINI_20m_30d', 'MINI_20m_30d,',
        'MINI_20m_30d,,BASIC_50m_30d', 'MINI_20m_30d, ,BASIC_50m_30d', '_20m_30d', 'MINI_20_30d',
        'MINI_20m_30', 'MINI_20M_30d', 'MINI_20m_30D', 'MINI_20m_30dx', 'MINI_20m_30d\ninvalid',
        'MINI voucher_20m_30d', '"MINI"_20m_30d', 'MINI=Other_20m_30d', `${'x'.repeat(257)}_20m_30d`,
        ...['0', '-1', '+1', '01', '1.5', '1e2', 'Infinity', `${Number.MAX_SAFE_INTEGER + 1}`].flatMap(value => [
            `MINI_${value}m_30d`, `MINI_20m_${value}d`
        ]), `MINI_20m_${Number.MAX_SAFE_INTEGER}d`
    ]) {
        assert.throws(() => parseVoucherTypes(value), /VOUCHER_TYPES/, value);
    }
});

test('voucher terms reject invalid shape, empty or oversized names, and non-positive or unsafe integers', () => {
    assert.equal(isVoucherType(preset), true);
    assert.equal(isVoucherType({...preset, name: ' O’Brien "special" \\ edition '}), true);
    for (const value of [null, [], 1, 'MINI', {},
        ...['', ' ', 'x'.repeat(257), 12].map(name => ({...preset, name})),
        ...[0, -1, 1.5, '20', null, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].flatMap(value => [
            {...preset, minutes: value}, {...preset, validityDays: value}
        ]),
        {...preset, validityDays: Number.MAX_SAFE_INTEGER}
    ]) {
        assert.equal(isVoucherType(value), false, JSON.stringify(value));
    }
});

test('validity remains within four-digit years even at the last permitted redemption time', t => {
    const now = Date.parse('2026-06-12T12:00:00.000Z');
    t.mock.timers.enable({apis: ['Date'], now});
    const daysLeft = Math.floor((Date.UTC(10000, 0, 1) - now) / (SECONDS_PER_DAY * 1000));
    assert.equal(isVoucherType({...preset, validityDays: daysLeft - VOUCHER_REDEMPTION_DAYS}), true);
    assert.equal(isVoucherType({...preset, validityDays: daysLeft - VOUCHER_REDEMPTION_DAYS + 1}), false);
    assert.equal(isVoucherType({...preset, validityDays: daysLeft}), false);
});

test('voucher codes use the exact alphabet and full canonical format', () => {
    for (let i = 0; i < 1000; i++) {assert.equal(isVoucherCode(generateVoucherCode()), true);}
    assert.equal(isVoucherCode('ABCD-2345'), true);
    for (const code of [null, 1, 'abcd-2345', 'ABCI-2345', 'ABCO-2345', 'ABCD-0145',
        'ABCD2345', ' ABCD-2345', 'ABCD-2345 ', 'xABCD-2345', 'ABCD-23456', 'ABCD-2345\n']) {
        assert.equal(isVoucherCode(code), false);
    }
});
