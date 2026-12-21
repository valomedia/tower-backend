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
import {parseVoucherTypes} from './vouchers';

const project = resolve(process.cwd(), '..');
const yaml = createRequire(resolve(project, 'package.json'))('js-yaml');
const tags = new WeakMap<object, string>();
const carrier = <T extends object>(value: T, tag: string): T => {tags.set(value, tag); return value;};
const intrinsic = (value: unknown, tag: string) => {
    const name = tag.slice(1);
    return {[name === 'Ref' ? name : `Fn::${name}`]:
        name === 'GetAtt' && typeof value === 'string' ? value.split('.') : value};
};
const schema = yaml.CORE_SCHEMA.withTags(yaml.mergeTag, yaml.timestampTag, yaml.binaryTag,
    {...yaml.strTag, tagName: '!', matchByTagPrefix: true, identify: () => false,
        resolve: (value: string, _explicit: boolean, tag: string) => intrinsic(value, tag)},
    yaml.defineSequenceTag('!', {...yaml.seqTag, matchByTagPrefix: true, identify: () => false,
        create: (tag: string) => carrier([], tag), finalize: (value: unknown[]) => intrinsic(value, tags.get(value)!)}),
    yaml.defineMappingTag('!', {...yaml.mapTag, matchByTagPrefix: true, identify: () => false,
        create: (tag: string) => carrier({}, tag), finalize: (value: object) => intrinsic(value, tags.get(value)!)}));
const template = yaml.load(readFileSync(resolve(project, 'template.yaml'), 'utf8'), {schema});
const deploySource = readFileSync(resolve(project, 'scripts/deploy.js'), 'utf8');

test('CloudFormation intrinsics preserve scalar, sequence and mapping values', () => {
    assert.deepEqual(yaml.load('scalar: !GetAtt Vouchers.Arn\n' +
        'sequence: !Sub ["${Name}", {Name: !Ref Vouchers}]\n' +
        'mapping: !Sub {Name: !Ref Vouchers}\n' +
        'attribute: N\n', {schema}), {
        scalar: {'Fn::GetAtt': ['Vouchers', 'Arn']},
        sequence: {'Fn::Sub': ['${Name}', {Name: {Ref: 'Vouchers'}}]},
        mapping: {'Fn::Sub': {Name: {Ref: 'Vouchers'}}},
        attribute: 'N'
    });
});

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

test('voucher environment references the table and plain-text parameter with an empty default', () => {
    assert.equal(template.Parameters.VoucherTypes.Type, 'String');
    assert.equal(template.Parameters.VoucherTypes.Default, '');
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

function deployOverrides(voucherTypes: string | undefined): string[] {
    const commands: Command[] = [];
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

function voucherParameter(overrides: string[], expected: string): string {
    const parameters = overrides.filter(value => value.startsWith('VoucherTypes='));
    assert.deepEqual(parameters, [`VoucherTypes="${expected}"`]);
    return parameters[0].slice('VoucherTypes="'.length, -1);
}

test('deployment defaults unset or empty VOUCHER_TYPES to an empty string', () => {
    for (const value of [undefined, '']) {
        assert.deepEqual(parseVoucherTypes(voucherParameter(deployOverrides(value), '')), []);
    }
});

test('deployment passes plain-text presets through ordinary SAM parameter quoting', () => {
    const value = 'MINI_20m_30d,BASIC_50m_30d,POWER_100m_30d';
    assert.deepEqual(parseVoucherTypes(voucherParameter(deployOverrides(value), value)), [
        {name: 'MINI', minutes: 20, validityDays: 30},
        {name: 'BASIC', minutes: 50, validityDays: 30},
        {name: 'POWER', minutes: 100, validityDays: 30}
    ]);
    const custom = `custom_20m-2_${Number.MAX_SAFE_INTEGER}m_1d`;
    assert.deepEqual(parseVoucherTypes(voucherParameter(deployOverrides(custom), custom)),
        [{name: 'custom_20m-2', minutes: Number.MAX_SAFE_INTEGER, validityDays: 1}]);
});

test('deployment forwards broader preset names without changing their terms', () => {
    const types = [' MINI voucher ', 'Grüße 日本 🎟', 'MINI=Other', 'ParameterKey=Other', String.raw`MINI\voucher`]
        .map(name => ({name, minutes: 17, validityDays: 7}));
    const value = types.map(({name, minutes, validityDays}) => `${name}_${minutes}m_${validityDays}d`).join(',');
    assert.deepEqual(parseVoucherTypes(voucherParameter(deployOverrides(value), value)), types);
});

test('deployment forwards VOUCHER_TYPES verbatim without parsing or trimming', () => {
    for (const value of ['invalid', ' \n\t', ' MINI_20m_30d, BASIC_50m_30d,\nPOWER_100m_30d ']) {
        assert.equal(voucherParameter(deployOverrides(value), value), value);
    }
});
