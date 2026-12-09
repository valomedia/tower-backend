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
import test from 'node:test';
import {createLocalDependencies} from './local';

const basic = (credentials: string) => `Basic ${Buffer.from(credentials).toString('base64')}`;

test('local authentication rejects malformed credentials with Unauthorized', async () => {
    const {authenticate} = createLocalDependencies();
    for (const token of ['Bearer not-a-basic-token', '', 'Basic ', 'Basic !!!', basic('integration.alice')]) {
        await assert.rejects(authenticate(token), (reason: unknown) => reason === 'Unauthorized');
    }
});

test('local authentication returns the Basic principal regardless of password', async () => {
    const {authenticate} = createLocalDependencies();
    for (const password of ['any-password', 'another-password']) {
        assert.equal(await authenticate(basic(`integration.alice:${password}`)), 'integration.alice');
    }
});
