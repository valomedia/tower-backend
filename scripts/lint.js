#!/usr/bin/env node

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

//
//  lint.js
//  tower-backend
//
//  Created by OpenClaw on 2026-07-09.
//

// Makes the script crash on unhandled rejections instead of silently ignoring them. In the future, promise rejections
// that are not handled will terminate the Node.js process with a non-zero exit code.
process.on('unhandledRejection', err => {
    throw err
});

const paths = require('../config/paths');
const { spawnOrFail } = require('./lib');

spawnOrFail('npm', ['ci', '--include=dev'], {cwd: paths.src}, false);
spawnOrFail('npm', ['run', 'lint'], {cwd: paths.src});
spawnOrFail('node', ['src/node_modules/eslint/bin/eslint.js', '--config', 'src/eslint.config.mjs',
    'tests/integration'], {cwd: paths.project});
spawnOrFail('npm', ['run', 'docs:check'], {cwd: paths.project});
