const test = require('node:test');
const assert = require('node:assert');
const { anonIp } = require('../analytics');

test('anonIp zeroes the last IPv4 octet', () => {
    assert.strictEqual(anonIp('93.45.120.211'), '93.45.120.0');
});

test('anonIp keeps only the IPv6 /48 prefix', () => {
    assert.strictEqual(anonIp('2a01:4f8:c17:1a2b::1'), '2a01:4f8:c17::');
});

test('anonIp leaves empty or unknown values alone', () => {
    assert.strictEqual(anonIp(''), '');
    assert.strictEqual(anonIp(undefined), '');
});
