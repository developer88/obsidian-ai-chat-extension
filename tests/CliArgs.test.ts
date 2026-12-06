import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
	escapeCmdExeArg,
	parseAndValidateCliArgs,
	sanitizeWslDistro,
	tokenizeCliArgs
} from '../src/utils/cliArgs';

describe('cliArgs utilities', () => {
	test('tokenizeCliArgs handles spaces, single quotes, double quotes, and Windows paths', () => {
		assert.deepEqual(tokenizeCliArgs(''), []);
		assert.deepEqual(tokenizeCliArgs('  --verbose   --model gpt-4  '), ['--verbose', '--model', 'gpt-4']);
		assert.deepEqual(
			tokenizeCliArgs('--system-prompt "You are a helpful assistant" --tag \'my tag\''),
			['--system-prompt', 'You are a helpful assistant', '--tag', 'my tag']
		);
		assert.deepEqual(
			tokenizeCliArgs('--dir "C:\\Program Files (x86)\\My App\\bin" --unc "\\\\wsl$\\Ubuntu\\home\\user"'),
			['--dir', 'C:\\Program Files (x86)\\My App\\bin', '--unc', '\\\\wsl$\\Ubuntu\\home\\user']
		);
		assert.deepEqual(
			tokenizeCliArgs('--msg "hello \\"world\\""'),
			['--msg', 'hello "world"']
		);
	});

	test('tokenizeCliArgs throws on unclosed quotes', () => {
		assert.throws(() => tokenizeCliArgs('--flag "unclosed'), /Unclosed quote/);
		assert.throws(() => tokenizeCliArgs("--flag 'unclosed"), /Unclosed quote/);
	});

	test('parseAndValidateCliArgs rejects dangerous shell metacharacters while allowing quoted parens', () => {
		assert.deepEqual(
			parseAndValidateCliArgs('--dir "C:\\Program Files (x86)\\tool" --verbose'),
			['--dir', 'C:\\Program Files (x86)\\tool', '--verbose']
		);

		const badInputs = [
			'--flag && calc',
			'--flag | whoami',
			'--flag; rm -rf /',
			'--flag > out.txt',
			'--flag < in.txt',
			'--flag $(whoami)',
			'--flag `id`',
			'--flag ^& calc',
			'--flag %COMSPEC%',
			'--flag (calc)',
			'--flag\nwhoami',
			'--flag\r\ncalc',
			'--flag "bad %PATH%"',
			'--flag "bad\nline"'
		];

		for (const input of badInputs) {
			assert.throws(() => parseAndValidateCliArgs(input), /Invalid shell metacharacters/, `Expected rejection for: ${input}`);
		}
	});

	test('escapeCmdExeArg caret-escapes bare cmd.exe metacharacters and strips newlines', () => {
		assert.equal(escapeCmdExeArg('--verbose'), '--verbose');
		assert.equal(escapeCmdExeArg('foo&calc'), 'foo^&calc');
		assert.equal(escapeCmdExeArg('a|b>c<d(e)^f%g'), 'a^|b^>c^<d^(e^)^^f^%g');
		// Verify spaces/quotes are not caret-escaped (handled by libuv quoting) and newlines are stripped
		assert.equal(escapeCmdExeArg('hello & world'), 'hello & world');
		assert.equal(escapeCmdExeArg('model_reasoning_effort="low"'), 'model_reasoning_effort="low"');
		assert.equal(escapeCmdExeArg('line1\r\nline2'), 'line1 line2');
	});

	test('sanitizeWslDistro allows valid distro names and rejects invalid ones', () => {
		assert.equal(sanitizeWslDistro(undefined), '');
		assert.equal(sanitizeWslDistro('   '), '');
		assert.equal(sanitizeWslDistro('Ubuntu-24.04'), 'Ubuntu-24.04');
		assert.equal(sanitizeWslDistro('  Debian  '), 'Debian');
		assert.equal(sanitizeWslDistro('Ubuntu; rm -rf /'), '');
		assert.equal(sanitizeWslDistro('Ubuntu & calc'), '');
	});
});
