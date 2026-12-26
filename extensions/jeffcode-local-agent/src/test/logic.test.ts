/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fitMessages } from '../contextWindow';
import { diffLines } from '../lineDiff';
import { IMessage } from '../messages';
import { AnswerBuilder } from '../messageStream';
import { needsApproval } from '../policy';
import { PermissionMode, ToolAction } from '../protocol';
import { parseNvidia, parseVmStat } from '../systemStats';
import { replaceOnce } from '../textEdit';

suite('Local agent', () => {

	test('only shows the lines that change, with two around', () => {
		assert.deepStrictEqual(diffLines('a\nb\nc\nd\ne', 'a\nb\nc\nX\ne').map(line => `${line.kind} ${line.text}`), ['same b', 'same c', 'removed d', 'added X', 'same e']);
	});

	test('replaces a text only when it is unique, and keeps the line endings of the file', () => {
		const attempt = (content: string, oldText: string, newText: string) => {
			try {
				return replaceOnce(content, oldText, newText);
			} catch {
				return 'refused';
			}
		};
		assert.deepStrictEqual([
			attempt('a\r\nb\r\nc', 'a\nb', 'x\ny'), attempt('a\nb', 'b', '$&\r\n'), attempt('a a', 'a', 'b'), attempt('a', 'z', 'b'), attempt('a', '', 'b'),
		], ['x\r\ny\r\nc', 'a\n$&\n', 'refused', 'refused', 'refused']);
	});

	test('asks before what the mode does not allow, and always outside of the project', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jeffcode-agent-'));
		try {
			const folder = path.join(root, 'project');
			await fs.mkdir(folder);
			await fs.mkdir(path.join(root, 'other'));
			await fs.symlink(path.join(root, 'other'), path.join(folder, 'link'), 'junction');
			const cases: [ToolAction, string | undefined, PermissionMode][] = [
				['read', 'src/a.ts', 'ask'], ['edit', 'src/a.ts', 'ask'], ['edit', 'src/a.ts', 'edits'], ['write', '..hidden/new.ts', 'edits'],
				['write', '../project2/a.ts', 'edits'], ['read', '../secret.txt', 'edits'], ['edit', '.vscode/tasks.json', 'edits'], ['write', '.GIT/hooks/x', 'edits'],
				['write', 'link/a.ts', 'edits'], ['command', undefined, 'edits'],
			];
			const answers = await Promise.all(cases.map(([action, file, mode]) => needsApproval(action, file && path.resolve(folder, file), mode, folder)));
			assert.deepStrictEqual(answers, [false, true, false, false, true, true, true, true, true, true]);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('makes room with the old results first, then with the old questions', () => {
		const long = 'x'.repeat(3000);
		const ask = (text: string): IMessage => ({ role: 'user', content: [{ type: 'text', text }] });
		const messages: IMessage[] = [
			ask('one'), { role: 'assistant', content: [{ type: 'tool_use', id: '1', name: 'read_file', input: {} }] },
			{ role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: long }] }, { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
			ask('two'), { role: 'assistant', content: [{ type: 'text', text: 'yes' }] }, ask('three'), { role: 'assistant', content: [{ type: 'text', text: long }] }, ask('four'),
		];
		const shape = (tokens: number) => {
			const result = fitMessages(messages, tokens);
			const block = typeof result[2]?.content === 'string' ? undefined : result[2]?.content[0];
			return [result.length, block?.type === 'tool_result' ? block.content === long : undefined];
		};
		assert.deepStrictEqual([shape(10_000), shape(1200), shape(1020), shape(10)], [[9, true], [9, false], [5, undefined], [1, undefined]]);
	});

	test('puts a streamed answer back together, and tells which tools are not valid', () => {
		const heard: string[] = [];
		const builder = new AnswerBuilder({ text: text => heard.push(`text ${text}`), thinking: text => heard.push(`thinking ${text}`), toolStart: () => heard.push('tool') });
		builder.accept({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } });
		builder.accept({ type: 'content_block_delta', index: 0, delta: { thinking: 'hm' } });
		builder.accept({ type: 'content_block_start', index: 1, content_block: { type: 'text' } });
		builder.accept({ type: 'content_block_delta', index: 1, delta: { text: 'Hi' } });
		builder.accept({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'a', name: 'read_file' } });
		builder.accept({ type: 'content_block_delta', index: 2, delta: { partial_json: '{"path":' } });
		builder.accept({ type: 'content_block_delta', index: 2, delta: { partial_json: '"x"}' } });
		builder.accept({ type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'b', name: 'read_file' } });
		builder.accept({ type: 'content_block_delta', index: 3, delta: { partial_json: '{oops' } });
		builder.accept({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 5, output_tokens: 7 } });
		const { content, invalid, stopReason, inputTokens, outputTokens } = builder.build();
		assert.deepStrictEqual({ heard, content, invalid: [...invalid], stopReason, inputTokens, outputTokens }, {
			heard: ['thinking hm', 'text Hi', 'tool', 'tool'],
			content: [{ type: 'text', text: 'Hi' }, { type: 'tool_use', id: 'a', name: 'read_file', input: { path: 'x' } }, { type: 'tool_use', id: 'b', name: 'read_file', input: {} }],
			invalid: ['b'], stopReason: 'tool_use', inputTokens: 5, outputTokens: 7,
		});
	});

	test('reads the memory and the graphics card', () => {
		const mebibyte = 1024 * 1024;
		assert.deepStrictEqual([
			parseNvidia('5344, 32607, 1, 37\r\n'), parseNvidia('100, 1000, [N/A], 50\n200, 1000, 80, 60\n'), parseNvidia('No devices were found'),
			parseVmStat('Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 10.\nPages active: 3.\nPages wired down:   2.\nPages occupied by compressor: 1.\n'), parseVmStat('?'),
		], [
			{ vramUsed: 5344 * mebibyte, vramTotal: 32607 * mebibyte, load: 1, temperature: 37 }, { vramUsed: 300 * mebibyte, vramTotal: 2000 * mebibyte, load: 80, temperature: 60 }, undefined,
			6 * 16384, undefined,
		]);
	});
});
