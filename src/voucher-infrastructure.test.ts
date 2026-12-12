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
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const project = resolve(process.cwd(), '..');
const yaml = createRequire(resolve(project, 'package.json'))('js-yaml');
const schema = yaml.DEFAULT_SCHEMA.extend(['scalar', 'sequence', 'mapping'].map(kind =>
    new yaml.Type('!', {kind, multi: true, construct: (value: unknown, tag: string) => {
        const name = tag.slice(1);
        return {[name === 'Ref' ? name : `Fn::${name}`]:
            name === 'GetAtt' && typeof value === 'string' ? value.split('.') : value};
    }})));
const template = yaml.load(readFileSync(resolve(project, 'template.yaml'), 'utf8'), {schema});
const deploySource = readFileSync(resolve(project, 'scripts/deploy.js'), 'utf8');

test('Vouchers has the code key, typed lookup indexes and enabled TTL', () => {
    const resource = template.Resources.Vouchers;
    assert.equal(resource.Type, 'AWS::DynamoDB::Table');
    assert.equal(resource.DeletionPolicy, 'Retain');
    assert.equal(resource.UpdateReplacePolicy, 'Retain');
    const table = resource.Properties;
    assert.equal(table.BillingMode, 'PAY_PER_REQUEST');
    assert.deepEqual(table.KeySchema, [{AttributeName: 'Code', KeyType: 'HASH'}]);
    assert.deepEqual(Object.fromEntries(table.AttributeDefinitions.map(
        (attribute: {AttributeName: string; AttributeType: string}) =>
            [attribute.AttributeName, attribute.AttributeType])), {
        Code: 'S', Minutes: 'N', CreatedAt: 'S', ValidityDays: 'N', ValidUntil: 'S', Username: 'S'
    });
    assert.equal(table.GlobalSecondaryIndexes.length, 3);
    for (const [name, range] of [['Minutes', 'CreatedAt'], ['ValidityDays', 'CreatedAt'], ['Username', 'ValidUntil']]) {
        assert.deepEqual(table.GlobalSecondaryIndexes.find((index: {IndexName: string}) => index.IndexName === name), {
            IndexName: name,
            KeySchema: [{AttributeName: name, KeyType: 'HASH'}, {AttributeName: range, KeyType: 'RANGE'}],
            Projection: {ProjectionType: 'ALL'}
        });
    }
    assert.deepEqual(table.TimeToLiveSpecification, {AttributeName: 'TTL', Enabled: true});
});

test('voucher environment references the table and JSON parameter with an empty default', () => {
    assert.equal(template.Parameters.VoucherTypes.Type, 'String');
    assert.equal(template.Parameters.VoucherTypes.Default, '[]');
    const variables = template.Globals.Function.Environment.Variables;
    assert.deepEqual(variables.VOUCHERS_TABLE_NAME, {Ref: 'Vouchers'});
    assert.deepEqual(variables.VOUCHER_TYPES, {Ref: 'VoucherTypes'});
});

for (const [name, handler, action, authorizer] of [
    ['CreateVouchers', 'createVouchersHandler', 'dynamodb:PutItem', undefined],
    ['RedeemVoucher', 'redeemVoucherHandler', ['dynamodb:GetItem', 'dynamodb:UpdateItem'], 'NONE']
] as const) {
    test(`${name} uses the required authorization and only its voucher table permissions`, () => {
        const apiAuth = template.Resources.TowerApi.Properties.Auth;
        assert.equal(apiAuth.DefaultAuthorizer, 'BasicAuthLambdaTokenAuthorizer');
        assert.deepEqual(apiAuth.Authorizers.BasicAuthLambdaTokenAuthorizer.FunctionArn,
            {'Fn::GetAtt': ['BasicAuthLambda', 'Arn']});
        const resource = template.Resources[`TowerBackend${name}Lambda`];
        assert.equal(resource.Type, 'AWS::Serverless::Function');
        const properties = resource.Properties;
        assert.equal(properties.Handler, `handlers.${handler}`);
        assert.deepEqual(Object.values(properties.Events), [{
            Type: 'Api',
            Properties: {
                RestApiId: {Ref: 'TowerApi'},
                Path: `/${handler.replace('Handler', '')}`,
                Method: 'POST',
                ...(authorizer ? {Auth: {Authorizer: authorizer}} : {})
            }
        }]);
        assert.equal(template.Globals.Function.Role, undefined);
        assert.equal(template.Globals.Function.Policies, undefined);
        assert.equal(properties.Role, undefined);
        assert.deepEqual(properties.Policies, [{Statement: [{
            Effect: 'Allow', Action: action, Resource: {'Fn::GetAtt': ['Vouchers', 'Arn']}
        }]}]);
        assert.equal(properties.Environment?.Variables?.VOUCHERS_TABLE_NAME, undefined);
        assert.equal(properties.Environment?.Variables?.VOUCHER_TYPES, undefined);
    });
}

type Command = {command: string; args: string[]};

function deployOverrides(voucherTypes: string | undefined, commands: Command[] = []): string[] {
    const env: Record<string, string> = {
        AWS_REGION: 'eu-central-1', AWS_CLOUDFORMATION_STACK: 'test-stack',
        AWS_S3_BUCKET: 'test-bucket', AWS_SAM_STAGE_NAME: 'Test',
        AUTH_URL: 'https://auth.example.test', SOURCE_URL: 'https://source.example.test'
    };
    if (voucherTypes !== undefined) {env.VOUCHER_TYPES = voucherTypes;}
    const record = (command: string, args: string[]) => {
        commands.push({command, args: Array.from(args)});
        return '[]';
    };
    const modules: Record<string, unknown> = {
        child_process: {spawnSync: (command: string, args: string[]) => {
            record(command, args);
            return {status: 0, stdout: '', stderr: ''};
        }},
        './lib': {spawnOrFail: record},
        '@dotenvx/dotenvx': {config: () => ({parsed: {}})},
        '../config/env': () => 'test.env'
    };
    runInNewContext(deploySource, {
        process: {
            env, argv: ['node', 'scripts/deploy.js'], on: () => {},
            exit: (code: number) => {throw new Error(`Unexpected deploy exit: ${code}`);}
        },
        console: {log: () => {}},
        require: (id: string) => {
            assert.ok(Object.hasOwn(modules, id), `Unexpected deployment dependency: ${id}`);
            return modules[id];
        }
    }, {filename: 'scripts/deploy.js', timeout: 1000});
    const deploys = commands.filter(({command, args}) => command === 'sam' && args[0] === 'deploy');
    assert.equal(deploys.length, 1);
    const args = deploys[0].args;
    const start = args.indexOf('--parameter-overrides');
    const end = args.indexOf('--capabilities', start);
    assert.ok(start >= 0 && end > start, 'SAM deploy must receive parameter overrides');
    return args.slice(start + 1, end);
}

function voucherParameter(overrides: string[], expectedJson: string): string {
    const parameters = overrides.filter(value => value.startsWith('VoucherTypes='));
    assert.deepEqual(parameters, [`VoucherTypes='${expectedJson}'`]);
    return parameters[0].slice("VoucherTypes='".length, -1)
        .replaceAll('\\ ', ' ').replaceAll('\\"', '"').replaceAll("\\'", "'");
}

test('deployment defaults unset VOUCHER_TYPES to an empty JSON array', () => {
    assert.deepEqual(JSON.parse(voucherParameter(deployOverrides(undefined), '[]')), []);
});

for (const [description, name, encodedName] of [
    ['plain text', 'MINI voucher', 'MINI voucher'],
    ['double quotes', 'Say "hi"', String.raw`Say \u0022hi\u0022`],
    ['backslashes', String.raw`C:\vouchers\ new\\end`, String.raw`C:\u005cvouchers\u005c new\u005c\u005cend`],
    ['apostrophes', "O'Brien", String.raw`O\u0027Brien`],
    ['equal signs and legacy SAM syntax', 'a=b ParameterKey=Other,ParameterValue=oops',
        String.raw`a\u003db ParameterKey\u003dOther,ParameterValue\u003doops`],
    ['mixed punctuation and whitespace', 'München "O\'Brien" \\ =\n\t',
        String.raw`München \u0022O\u0027Brien\u0022 \u005c \u003d\n\t`]
]) {
    test(`deployment preserves voucher JSON containing ${description} through SAM unquoting`, () => {
        const types = [{name, minutes: 20, validityDays: 30}];
        const overrides = deployOverrides(JSON.stringify(types, null, 2));
        const encodedJson = `[{"name":"${encodedName}","minutes":20,"validityDays":30}]`;
        assert.deepEqual(JSON.parse(voucherParameter(overrides, encodedJson)), types);
    });
}

test('malformed VOUCHER_TYPES fails before any tool, build or cloud command', () => {
    for (const value of ['not json', '[', '[{"name":"MINI",}]']) {
        const commands: Command[] = [];
        assert.throws(() => deployOverrides(value, commands), {name: 'SyntaxError'});
        assert.deepEqual(commands, [], value);
    }
});
