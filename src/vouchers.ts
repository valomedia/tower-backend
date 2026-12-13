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

import {randomInt} from 'node:crypto';

/** A display preset or an assistant-supplied voucher's immutable terms. */
export interface VoucherType {
    /** Display name, stored verbatim rather than interpreted by the backend. */
    name: string;
    /** Positive whole number of minutes granted by the voucher. */
    minutes: number;
    /** Positive whole number of fixed 24-hour days starting at redemption. */
    validityDays: number;
}

/** Number of seconds in a fixed day, independent of time zone and daylight saving. */
export const SECONDS_PER_DAY = 86_400;

/** Number of fixed days after creation during which an unused voucher can be redeemed. */
export const VOUCHER_REDEMPTION_DAYS = 730;

/** Check voucher terms without consulting the advertised presets. */
export const isVoucherType = (value: unknown): value is VoucherType => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {return false;}
    const {name, minutes, validityDays} = value as VoucherType;
    return typeof name === 'string' && name.trim().length > 0 && name.length <= 256
        && Number.isSafeInteger(minutes) && minutes > 0
        && Number.isSafeInteger(validityDays) && validityDays > 0
        // Keep validity ends in the indexed four-digit-year range even at the redemption deadline.
        && Date.now() + (validityDays + VOUCHER_REDEMPTION_DAYS) * SECONDS_PER_DAY * 1000 < Date.UTC(10000, 0, 1);
};

/** Parse comma-separated NAME_20m_30d presets; blank values advertise none and invalid configuration throws. */
export const parseVoucherTypes = (value: string | undefined): VoucherType[] => {
    if (!value?.trim()) {return [];}
    return value.split(',').map(entry => {
        const match = /^([A-Za-z0-9_-]{1,256})_([1-9]\d*)m_([1-9]\d*)d$/.exec(entry.trim());
        const type = match && {name: match[1], minutes: Number(match[2]), validityDays: Number(match[3])};
        if (!isVoucherType(type)) {
            throw new Error('VOUCHER_TYPES must contain comma-separated NAME_<minutes>m_<days>d presets');
        }
        return type;
    });
};

/** Generate a cryptographically random code; persistence must still enforce uniqueness. */
export const generateVoucherCode = (): string => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const characters = Array.from({length: 8}, () => alphabet[randomInt(alphabet.length)]).join('');
    return `${characters.slice(0, 4)}-${characters.slice(4)}`;
};

/** Accept only complete, canonical voucher codes, excluding ambiguous I, O, 0 and 1. */
export const isVoucherCode = (value: unknown): value is string =>
    typeof value === 'string' && value.length === 9 && /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(value);
