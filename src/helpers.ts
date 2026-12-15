/*
 * Copyright (c) 2023-2026 valo.media GmbH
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

/**
 * Request parsing, response construction, record conversion, and opening-hours utilities.
 *
 * @module
 */

import type { UUID } from 'node:crypto';

/**
 * DynamoDB string and number attributes read by the record converters.
 *
 * @inline
 */
type DynamoStringNumberAttributes = Record<string, {
    /** String attribute value. */
    S?: string;
    /** Numeric attribute value encoded as a decimal string. */
    N?: string
} | undefined>;

/** Minimal queued assistance request reconstructed from a DynamoDB item. */
export interface AssistanceRequestRecord {
    /** Identity of the user waiting for assistance, without profile or ACS fields. */
    user: {
        /** Internal username used as the assistance request's key. */
        username: string
    };
    /** Date and time when the user first requested assistance. */
    startDateTime: Date;
}

/** User profile and ACS identity reconstructed from DynamoDB attributes. */
export interface UserRecord {
    /** Internal username shared by the profile and communication-identity records. */
    username: string;
    /** Azure Communication Services user identifier. */
    communicationUserId: string;
    /** Given name, if stored. */
    firstName?: string;
    /** Family name, if stored. */
    lastName?: string;
    /** Gender, if stored. */
    gender?: string;
    /** Birthdate, conventionally formatted as YYYY-MM-DD, if stored. */
    birthdate?: string;
    /** Preferred contact phone number, if stored. */
    phone?: string;
    /** Preferred contact e-mail address, if stored. */
    email?: string;
}

/** Regular weekly hours and date-specific exceptions used to build a daily schedule. */
export interface OpeningHoursConfig {
    /**
     * Seven daily lists of local-time intervals, indexed from Sunday (0) to Saturday (6).
     * Each interval contains a start and end time formatted as HH:MM.
     * Omission contributes no regular intervals to the calculation.
     */
    hours?: string[][][];
    /**
     * Additional intervals with local start and end timestamps formatted as YYYY-MM-DDTHH:MM.
     * These are included on their start date, even on holidays.
     */
    extraHours: string[][];
    /** Dates formatted as YYYY-MM-DD on which regular weekly hours are suppressed. */
    holidays: string[];
}

/**
 * Reconstruct a queued request when its required attributes exist and its TTL has not passed.
 *
 * @param item DynamoDB attributes containing Username, DateTime, and TTL in epoch seconds.
 * @returns The minimal request, or undefined for missing attributes or a TTL before the current second.
 */
export const assistanceRequestFromItem = (
    {
        Username,
        DateTime,
        TTL
    }: DynamoStringNumberAttributes
): AssistanceRequestRecord | undefined => {
    if (!Username?.S
        || !DateTime?.S
        || !TTL?.N
        || +TTL.N < Math.floor(Date.now() / 1000)
    ) {return;}
    return {
        user: {
            username: Username.S,
        },
        startDateTime: new Date(DateTime.S)
    };
};

/**
 * Reconstruct a user from combined profile and communication-identity attributes.
 *
 * @param item DynamoDB attributes containing Username, CommunicationUserId, and optional profile fields.
 * @returns The user, or undefined if either required identity attribute is absent or empty.
 */
export const userFromItem = (
    {
        Username,
        CommunicationUserId,
        FirstName,
        LastName,
        Gender,
        Birthdate,
        Phone,
        Email
    }: DynamoStringNumberAttributes
): UserRecord | undefined => {
    if (!Username?.S || !CommunicationUserId?.S) {return;}
    return {
        username: Username.S,
        communicationUserId: CommunicationUserId.S,
        firstName: FirstName?.S,
        lastName: LastName?.S,
        gender: Gender?.S,
        birthdate: Birthdate?.S,
        phone: Phone?.S,
        email: Email?.S
    };
};

/**
 * Check whether a string is a syntactically valid e-mail address.
 *
 * This is a deliberately loose check, intended only to reject obvious typos. It does not guarantee that the address
 * actually exists or accepts mail.
 *
 * @param email  The string to validate.
 *
 * @return true if the string looks like a valid e-mail address, false otherwise.
 */
export const isValidEmail = (email: string): boolean =>
    typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/**
 * Parse a JSON request body without validating its fields.
 *
 * Arrays and null pass the object check as well as ordinary JSON objects.
 *
 * @param event Request event carrying the JSON-encoded body.
 * @returns The parsed object, array, or null; undefined for invalid JSON or other primitive values.
 */
export const request = ({body}: {
    /** JSON-encoded request body; base64 decoding is not performed. */
    body: string
}): {
    /**
     * Unvalidated value read from the parsed body by property name.
     *
     * @param key Property name to read from the parsed body.
     */
    [key: string]: any
}|undefined => {
    try {
        const result = JSON.parse(body);
        return typeof result == 'object' ? result : undefined;
    } catch {
        return undefined;
    }
};

/**
 * Build an API Gateway-style response without serializing or encoding its body.
 *
 * @param statusCode HTTP status code to return.
 * @param contentType Media type of the response body.
 * @param body Response payload, passed through unchanged; serialize JSON before calling.
 * @param isBase64Encoded Whether the supplied body is already base64-encoded.
 * @returns The response envelope consumed by API Gateway.
 */
export const response = (statusCode: number, contentType: string, body: any, isBase64Encoded = false) => ({
    /** HTTP status code returned to the caller. */
    statusCode: statusCode,
    /** HTTP headers describing the response body. */
    headers: {
        /** Media type supplied by the caller. */
        'Content-Type': contentType,
    },
    /** Caller-supplied payload, with no automatic serialization or encoding. */
    body: body,
    /** Whether API Gateway should decode the body from base64. */
    isBase64Encoded
});

/**
 * Calculate opening hours for a given date.
 *
 * Regular intervals are omitted on holidays, but extra intervals remain in effect.
 * Returned dates use the process's local time zone; intervals are neither sorted nor merged.
 *
 * @param date  The date to calculate the opening hours for, formatted as YYYY-MM-DD.
 * @param config  The regular hours, extra hours, and holidays to use for the calculation.
 *
 * @returns A list of time intervals, each specified by a tuple of a start and end Date.
 */
export const calculateOpeningHours = (date: string, {hours, extraHours, holidays}: OpeningHoursConfig): Date[][] => [
    !holidays.includes(date) && hours && hours[(new Date(date)).getUTCDay()].map(x => x.map(y => date + "T" + y)),
    extraHours.filter(([x]) => x.startsWith(date))
]
    .flat()
    .filter((x): x is string[] => !!x)
    .map(interval => interval.map(date => {
        const components = date.split(/[-T:]/);
        return new Date(+components[0], +components[1] - 1, +components[2], +components[3], +components[4])
    }));

/**
 * Check for a case-insensitive, hyphenated UUID shape without restricting version or variant.
 *
 * @param uuid Value to test for the 8-4-4-4-12 hexadecimal format.
 * @returns Whether the value is a string with the expected UUID shape.
 */
export const isUUID = (uuid: any): uuid is UUID =>
    typeof uuid == 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){4}[0-9a-f]{8}$/i.test(uuid);

/**
 * Get the username for a given UUID.
 *
 * End users currently do not need to create an account. Instead, each device will register for a random UUID when the
 * user first uses the service. Since we normally have human-readable usernames, we need to map this UUID to the actual
 * username to be used internally.
 * The mapping lowercases the UUID and prefixes it with the string "user_".
 *
 * @param uuid The UUID to calculate the username for.
 *
 * @returns The username to use for the user with the given UUID.
 */
export const userIdToUsername = (uuid: UUID) => 'user_' + uuid.toLowerCase();
