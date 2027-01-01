/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { promises as fs } from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { AdapterServer } from '../adapterServer';
import { describeSession, fitMessages } from '../contextWindow';
import { ConversationArchive, ConversationStore, IConversation } from '../conversationStore';
import { FileHistory } from '../fileHistory';
import { detectLanguage, parseLocale } from '../language';
import { diffLines } from '../lineDiff';
import { askPatiently, isLoadingRefusal, LoadingRefusal } from '../loadingRefusal';
import { findMentions, rankFiles, splitMentions } from '../mentions';
import { IMessage } from '../messages';
import { MessageQueue } from '../messageQueue';
import { MessageRecall } from '../messageRecall';
import { AnswerBuilder } from '../messageStream';
import { encodePng, findPreview, readPsd } from '../pictureFormats';
import { isPossible, needsApproval } from '../policy';
import { outlineFiles, readProjectIntro } from '../projectIntro';
import { PermissionMode, ToolAction } from '../protocol';
import { checkFit, chooseShare } from '../memoryFit';
import { MemoryNeeds, parseEstimate } from '../memoryNeeds';
import { modelParts, readTableSize } from '../modelFile';
import { LoadSplitter, parseNvidia, parseProcesses, parseVmStat } from '../systemStats';
import { pickEffort, sortEfforts, thinkingParameters } from '../thinking';
import { htmlToText, isPrivateAddress, parseResults } from '../web';
import { replaceOnce } from '../textEdit';
import { moveBefore } from '../tabOrder';
import { cleanTitle } from '../titles';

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

	test('only lets a mode use its own tools', () => {
		const actions: ToolAction[] = ['read', 'list', 'search', 'edit', 'write', 'command', 'other', 'web'];
		const modes: PermissionMode[] = ['ask', 'edits', 'read', 'chat'];
		assert.deepStrictEqual(modes.map(mode => actions.filter(action => isPossible(action, mode)).join(' ')), [actions.join(' '), actions.join(' '), 'read list search web', 'web']);
	});

	test('tells the agent about the project: its notes, or its README, in the room there is', async () => {
		const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'jeffcode-intro-'));
		try {
			const read = (contextLength: number) => readProjectIntro(folder, contextLength, async () => ['src/a.ts', 'src/ui/b.ts', 'README.md']);
			await fs.writeFile(path.join(folder, 'README.md'), 'A game');
			const withReadme = await read(65_536);
			await fs.writeFile(path.join(folder, 'AGENTS.md'), 'Use tabs');
			await fs.writeFile(path.join(folder, 'CLAUDE.md'), 'Use tabs');
			const withNotes = await read(65_536);
			await fs.writeFile(path.join(folder, 'CLAUDE.md'), 'x'.repeat(100_000));
			const long = await read(8192);
			const outline = 'src/ (2 files)\nsrc/ui/ (1 file)\nREADME.md';
			assert.deepStrictEqual([withReadme, withNotes, long.length < 2700, long.endsWith('[Cut. Read CLAUDE.md for the rest.]'), outlineFiles(Array.from({ length: 200 }, (_, index) => `f${index}/a`)).split('\n').length], [
				`Main folders and files:\n${outline}\n\nREADME.md, written for this project:\nA game`,
				`Main folders and files:\n${outline}\n\nAGENTS.md, written for this project:\nUse tabs`, true, true, 81,
			]);
		} finally {
			await fs.rm(folder, { recursive: true, force: true });
		}
	});

	test('finds the table of a model that stays out of the graphics card', () => {
		const int = (value: number) => {
			const buffer = Buffer.alloc(4);
			buffer.writeUInt32LE(value);
			return buffer;
		};
		const long = (value: number) => {
			const buffer = Buffer.alloc(8);
			buffer.writeBigUInt64LE(BigInt(value));
			return buffer;
		};
		const text = (value: string) => Buffer.concat([long(value.length), Buffer.from(value)]);
		const tensor = (name: string, offset: number) => Buffer.concat([text(name), int(2), long(8), long(8), int(0), long(offset)]);
		const create = (...tensors: Buffer[]) => Buffer.concat([
			Buffer.from('GGUF'), int(3), long(tensors.length), long(2), text('words'), int(9), int(8), long(2), text('a'), text('b'), text('count'), int(4), int(7), ...tensors,
		]);
		const table = 'per_layer_token_embd.weight';
		const last = create(tensor('a', 0), tensor(table, 96));
		const start = Math.ceil(last.length / 32) * 32;
		assert.throws(() => readTableSize(last.subarray(0, 60), 1000), RangeError);
		assert.deepStrictEqual([
			readTableSize(last, start + 496), readTableSize(create(tensor('b', 320), tensor(table, 64), tensor('a', 0)), 5000), readTableSize(create(tensor('a', 0)), 5000),
			modelParts('x/m-00001-of-00002.gguf'), modelParts('x/m.gguf'),
		], [400, 256, 0, ['x/m-00001-of-00002.gguf', 'x/m-00002-of-00002.gguf'], ['x/m.gguf']]);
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

	test('recognizes the language of an answer, and of the system', () => {
		assert.deepStrictEqual([
			'J\'ai retiré les coins arrondis de toutes les cartes de la page. Les deux fichiers sont à jour.',
			'I have removed the rounded corners from all the cards on the page. Both files are up to date.',
			'He quitado las esquinas redondeadas de todas las tarjetas de la página, y los archivos están al día.',
			'OK.', '```ts\nconst the = is(and, of, to, in, for);\n```',
		].map(detectLanguage), ['fr', 'en', 'es', undefined, undefined]);
		assert.deepStrictEqual(['\r\nHKEY_CURRENT_USER\\Control Panel\\International\r\n    LocaleName    REG_SZ    fr-FR\r\n', 'pt_BR\n', 'zh-Hans-CN', 'en_US.UTF-8', 'de_DE@euro', 'C', ''].map(parseLocale), ['fr', 'pt', 'zh', 'en', 'de', undefined, undefined]);
	});

	test('finds the files that are mentioned, and those that answer a search', () => {
		assert.deepStrictEqual(findMentions('Look at @src/a.ts, (@"my file.md") and me@home.com or @src/a.ts. @'), ['src/a.ts', 'my file.md']);
		assert.deepStrictEqual(splitMentions('@a.md, see\n(@"b c.md") @ @...'), [{ text: '@a.md', path: 'a.md' }, { text: ', see\n(' }, { text: '@"b c.md"', path: 'b c.md' }, { text: ') @ @...' }]);
		const files = ['src/components/PhotoCard.tsx', 'src/pages/photo/index.ts', 'README.md', 'src/photo.css'];
		assert.deepStrictEqual([rankFiles(files, 'photo', 4, true), rankFiles(files, 'pcard', 4, true), rankFiles(files, 'pages\\', 1, true), rankFiles(files, 'pages\\', 1, false), rankFiles(files, '', 2, true).length, rankFiles(files, 'zz', 4, true)], [
			['src/photo.css', 'src/pages/photo/', 'src/components/PhotoCard.tsx', 'src/pages/photo/index.ts'],
			['src/components/PhotoCard.tsx'], ['src/pages/photo/'], ['src/pages/photo/index.ts'], 2, [],
		]);
	});

	test('puts the files back as they were before a message', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jeffcode-agent-'));
		try {
			const [edited, created, touched] = ['a.txt', 'new/b.txt', 'c.txt'].map(name => path.join(root, name));
			const write = async (history: FileHistory, turn: string, file: string, content: string) => {
				await history.before(turn, file);
				await fs.mkdir(path.dirname(file), { recursive: true });
				await fs.writeFile(file, content);
				await history.after(file);
			};
			const state = () => Promise.all([edited, created, touched].map(file => fs.readFile(file, 'utf8').catch(() => 'none')));
			await fs.writeFile(edited, 'one');
			await fs.writeFile(touched, 'mine');
			await write(new FileHistory(path.join(root, 'history')), '1', edited, 'two');
			const history = new FileHistory(path.join(root, 'history')); // As after a restart.
			await write(history, '2', edited, 'three');
			await write(history, '2', edited, 'four');
			await write(history, '2', created, 'new');
			await write(history, '2', touched, 'changed');
			await fs.writeFile(touched, 'changed again by someone else');
			const seen: unknown[] = [];
			const second = new Set(['2']);
			const plan = await history.plan(second);
			seen.push(plan.changedSince.map(file => path.basename(file)));
			await history.restore(plan, second);
			seen.push(await state());
			await write(history, '3', edited, 'five');
			await history.merge(new Set(['3']), '1'); // Only the conversation is undone.
			const first = new Set(['1']);
			const all = await history.plan(first);
			seen.push(all.changedSince);
			await history.restore(all, first);
			seen.push(await state(), (await history.plan(new Set(['1', '2', '3']))).files);
			assert.deepStrictEqual(seen, [['c.txt'], ['two', 'none', 'mine'], [], ['one', 'none', 'mine'], []]);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('finds what a command made, and never removes what it did not make', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jeffcode-agent-'));
		try {
			const project = path.join(root, 'project');
			const write = async (name: string, content: string) => {
				await fs.mkdir(path.dirname(path.join(project, name)), { recursive: true });
				await fs.writeFile(path.join(project, name), content);
			};
			const left = async () => (await fs.readdir(project, { recursive: true })).map(name => name.split(path.sep).join('/')).sort();
			const names = (files: readonly string[]) => files.map(file => path.relative(project, file).split(path.sep).join('/')).sort();
			await write('mine.txt', 'mine');
			const history = new FileHistory(path.join(root, 'history'));
			const finish = await history.beforeCommand('1', project);
			await write('made/deep/a.txt', 'a');
			await write('made/b.txt', 'b');
			await write('mine.txt', 'changed by the command');
			await write('node_modules/x/index.js', 'x');
			await fs.mkdir(path.join(project, 'empty'));
			await finish();
			await history.before('1', path.join(project, 'agent', 'c.txt'));
			await write('agent/c.txt', 'c');
			await history.after(path.join(project, 'agent', 'c.txt'));
			await write('made/later.txt', 'by the user, after the command');
			await write('made/b.txt', 'changed by the user');
			const turns = new Set(['1']);
			const again = new FileHistory(path.join(root, 'history')); // As after a restart.
			const plan = await again.plan(turns);
			const removed: string[] = [];
			await again.restore(plan, turns, async file => {
				removed.push(file);
				await fs.rm(file);
			});
			assert.deepStrictEqual({ byCommand: names(plan.files.filter(file => file.byCommand).map(({ file }) => file)), changedSince: names(plan.changedSince), removed: names(removed), left: await left() }, {
				byCommand: ['made/b.txt', 'made/deep/a.txt'], changedSince: ['made/b.txt'], removed: ['agent/c.txt', 'made/b.txt', 'made/deep/a.txt'],
				left: ['made', 'made/later.txt', 'mine.txt', 'node_modules', 'node_modules/x', 'node_modules/x/index.js'],
			});
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('leaves alone what a command moved, and what was there before', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jeffcode-agent-'));
		try {
			const project = path.join(root, 'project');
			await fs.mkdir(project);
			await fs.writeFile(path.join(project, 'mine.txt'), 'mine');
			const history = new FileHistory(path.join(root, 'history'));
			const finish = await history.beforeCommand('1', project);
			await fs.rename(path.join(project, 'mine.txt'), path.join(project, 'moved.txt'));
			await finish();
			await (await history.beforeCommand('2', project))();
			const missing = await history.beforeCommand('3', path.join(root, 'nowhere'));
			await missing();
			assert.deepStrictEqual((await history.plan(new Set(['1', '2', '3']))).files, []);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('keeps every change when the agent uses several tools at once', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jeffcode-agent-'));
		try {
			const history = new FileHistory(path.join(root, 'history'));
			const files = Array.from({ length: 12 }, (_, index) => path.join(root, `${index}.txt`));
			await Promise.all(files.map(async file => {
				await history.before('1', file);
				await fs.writeFile(file, 'x');
				await history.after(file);
			}));
			const plan = await new FileHistory(path.join(root, 'history')).plan(new Set(['1']));
			assert.deepStrictEqual([plan.files.length, plan.changedSince], [files.length, []]);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('brings back the previous messages, then what was being written', () => {
		const recall = new MessageRecall();
		const seen = [recall.isActive, recall.move(1), recall.start(['last', 'first'], 'draft'), recall.move(1), recall.move(1), recall.move(-1), recall.move(-1), recall.isActive, recall.move(-1), recall.start([], 'draft'), recall.isActive];
		assert.deepStrictEqual(seen, [false, undefined, 'last', 'first', undefined, 'last', 'draft', false, undefined, undefined, false]);
	});

	test('keeps the conversations of every project, and finds the old ones', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jeffcode-agent-'));
		try {
			const open = (project: string) => new ConversationStore(path.join(root, project, 'extension', 'conversations'));
			const [mine, other] = [open('a'), open('b')];
			const days = (count: number) => Date.now() - count * 24 * 60 * 60 * 1000;
			const conversation = (id: string, date: number): IConversation => ({ id, title: `The "${id}"`, date, harness: 'jeffcode', items: [], session: undefined });
			await mine.save(conversation('new', days(1)));
			await mine.save(conversation('old', days(40)));
			await mine.save(conversation('open', days(50)));
			await other.save({ ...conversation('older', days(100)), items: [{ kind: 'text', id: '1', text: 'x'.repeat(10_000) }] });
			await fs.mkdir(other.historyDirectory('older'), { recursive: true });
			await fs.writeFile(path.join(other.historyDirectory('older'), 'copy'), 'x'.repeat(5000));
			await fs.writeFile(path.join(root, 'b', 'extension', 'conversations', 'broken.json'), '{');
			const archive = new ConversationArchive(root, 'extension', mine);
			const expired = async (limit: number) => (await archive.findExpired(limit, new Set(['open']))).map(({ id }) => id).sort();
			const { count, bytes } = await archive.measure();
			assert.deepStrictEqual({ listed: (await mine.list()).map(({ id, title }) => [id, title]), count, isMeasured: bytes > 15_000 && bytes < 17_000, expired: [await expired(30), await expired(90), await expired(0)] }, {
				listed: [['new', 'The "new"'], ['old', 'The "old"'], ['open', 'The "open"']], count: 4, isMeasured: true, expired: [['old', 'older'], ['older'], []],
			});
			await other.delete('older');
			assert.deepStrictEqual([await other.list(), (await archive.measure()).count], [[], 3]);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('reads the flattened picture of a Photoshop file, and the preview of a raw photo', () => {
		const number = (value: number, size: number) => {
			const buffer = Buffer.alloc(size);
			buffer.writeUIntBE(value, 0, size);
			return buffer;
		};
		// Two by two: a packed line of the same value, then a line as it is.
		const lines = [[255, 10], [0, 20], [30, 40]].flatMap(([same, other]) => [Buffer.from([0xFF, same]), Buffer.from([1, other, other + 1])]);
		const header = [Buffer.from('8BPS'), number(1, 2), Buffer.alloc(6), number(3, 2), number(2, 4), number(2, 4), number(8, 2), number(3, 2), Buffer.alloc(12), number(1, 2)];
		const pixels = readPsd(Buffer.concat([...header, ...lines.map(line => number(line.length, 2)), ...lines]), 100);
		assert.deepStrictEqual(pixels && { ...pixels, data: [...pixels.data] }, { width: 2, height: 2, data: [255, 0, 30, 255, 0, 30, 10, 20, 40, 11, 21, 41] });
		assert.deepStrictEqual([encodePng(pixels!).readUInt32BE(16), encodePng(pixels!).toString('latin1', 1, 4)], [2, 'PNG']);

		const jpeg = (width: number, fill: number, frame = 0xC0) => Buffer.from([
			0xFF, 0xD8, 0xFF, frame, 0, 11, 8, 0, 10, 0, width, 1, 1, 0x11, 0, 0xFF, 0xDA, 0, 8, 1, 1, 0, 0, 63, 0, fill, 0xFF, 0, fill, 0xFF, 0xD9,
		]);
		const preview = findPreview(Buffer.concat([Buffer.from('raw'), jpeg(16, 1), Buffer.from([0xFF, 0xD8, 0xFF, 0]), jpeg(200, 2), jpeg(250, 3, 0xC3)]));
		assert.deepStrictEqual([preview && Buffer.compare(preview, jpeg(200, 2)), findPreview(Buffer.from('nothing'))], [0, undefined]);
	});

	test('sends the messages that wait in order, but not while the user holds or changes them', () => {
		let count = 0;
		const queue = new MessageQueue(() => String(++count));
		const draft = (text: string) => ({ text, images: [], documents: [] });
		const next = () => queue.next()?.text;
		['a', 'b', 'c', 'd'].forEach(text => queue.add(draft(text)));
		queue.startEdit('1');
		const edited = next();
		queue.endEdit('1', 'A');
		queue.isHeld = true;
		const held = next();
		queue.isHeld = false;
		const first = next();
		const now = queue.take('3')?.text;
		queue.startEdit('2');
		queue.take('2');
		const afterDelete = next();
		queue.add(draft('e'));
		queue.endEdit('5', '');
		assert.deepStrictEqual({ edited, held, first, now, afterDelete, again: queue.take('3'), left: queue.view }, {
			edited: undefined, held: undefined, first: 'A', now: 'c', afterDelete: 'd', again: undefined, left: { isHeld: false, messages: [] },
		});
	});

	test('moves a tab before another one, or to the end', () => {
		const move = (id: string, before: string | undefined) => moveBefore(['a', 'b', 'c'].map(name => ({ id: name })), id, before).map(tab => tab.id).join('');
		assert.deepStrictEqual([move('c', 'a'), move('a', 'c'), move('a', undefined), move('b', 'closed'), move('b', 'b'), move('closed', 'a')], ['cab', 'bac', 'bca', 'acb', 'abc', 'abc']);
	});

	test('keeps only the name of a conversation', () => {
		assert.deepStrictEqual([
			'"Coins droits des cartes."', '**Titre : Fond noir de la page**\n\nVoici pourquoi.', 'Here is the name:\n- Smiley de la page faune', '<think>\nhm\n</think>\nPhoto', '  ',
			'Un nom beaucoup trop long pour tenir dans la liste des conversations du panneau',
		].map(cleanTitle), ['Coins droits des cartes', 'Fond noir de la page', 'Smiley de la page faune', 'Photo', undefined, 'Un nom beaucoup trop long pour tenir dans la liste des…']);
	});

	test('tells the share of the local model in the use of the computer', () => {
		const splitter = new LoadSplitter();
		assert.deepStrictEqual([
			[splitter.split(10, false), splitter.split(90, true), splitter.split(5, true), splitter.split(20, false).agent],
			parseProcesses('"llama-server.exe","7372","Console","1","4\u00a0381\u00a0604 Ko"\r\n"llama-server.exe","12","Console","1","1,024 K"\r\n'),
			parseProcesses('  2048 /Users/me/.lmstudio/llama-server\n 900 /bin/zsh\n'), parseProcesses('INFO: No tasks'),
		], [
			[{ used: 10, agent: 0, total: 100 }, { used: 90, agent: 80, total: 100 }, { used: 5, agent: 0, total: 100 }, 0],
			(4381604 + 1024) * 1024, 2048 * 1024, 0,
		]);
	});

	test('compares the memory a model needs with what is free', () => {
		const gibibyte = 1024 ** 3;
		const need = parseEstimate('Model: x\nContext Length: 65,536\nEstimated GPU Memory:   22.15 GiB\nEstimated Total Memory: 1,024.5 GiB\n');
		const stats = (used: number, agent: number) => ({ ram: { used: 20, agent: 0, total: 100 }, cpu: { used: 0, agent: 0, total: 100 }, gpu: { vram: { used, agent, total: 32 }, load: undefined, temperature: undefined } });
		const model = { gpu: 24, total: 40 };
		assert.deepStrictEqual([
			need && [need.gpu / gibibyte, need.total / gibibyte], parseEstimate('Error: no model'),
			[stats(4, 0), stats(20, 0), stats(20, 16)].map(current => checkFit(model, current)), checkFit({ gpu: 24, total: 200 }, stats(4, 0)).fit, checkFit(model, { ...stats(0, 0), gpu: undefined }),
		], [
			[22.15, 1024.5], undefined,
			[{ fit: 'fits', needed: 24, free: 28 }, { fit: 'slow', needed: 24, free: 12 }, { fit: 'fits', needed: 24, free: 28 }], 'impossible', { fit: 'fits', needed: 40, free: 80 },
		]);
	});

	test('puts a whole model on the graphics card only when it has room, once the memory is freed', async () => {
		const choose = async (need: number | undefined, ...used: (number | undefined)[]) => {
			let reads = 0;
			const share = await chooseShare(need === undefined ? undefined : { gpu: need, total: need }, async () => {
				const value = used[Math.min(reads++, used.length - 1)];
				return value === undefined ? undefined : { used: value, total: 32 };
			}, async () => { });
			return { share, reads };
		};
		assert.deepStrictEqual([await choose(26, 3), await choose(26, 25, 25, 3), await choose(26, 20), await choose(34, 3), await choose(26, undefined), await choose(undefined, 3)], [
			{ share: 1, reads: 1 }, { share: 1, reads: 3 }, { share: undefined, reads: 5 }, { share: undefined, reads: 1 }, { share: undefined, reads: 1 }, { share: undefined, reads: 0 },
		]);
	});

	test('tells when the memory a model needs is not known yet, and when it cannot be', async () => {
		const asked: string[] = [];
		const saved = new Map<string, object>();
		const state = { keys: () => [...saved.keys()], get: <T>(key: string, value?: T) => (saved.get(key) as T | undefined) ?? value, update: async (key: string, value: object) => { saved.set(key, value); } };
		let changes = 0;
		const needs = new MemoryNeeds(state as ConstructorParameters<typeof MemoryNeeds>[0], () => changes++, async args => {
			asked.push(args.slice(1).join(' '));
			if (args[1] === 'broken') {
				throw new Error('No such model');
			}
			return 'Estimated GPU Memory: 3 GiB\nEstimated Total Memory: 3 GiB';
		}, async () => 1024 ** 3);
		const automatic = { model: 'a', contextLength: 8192, gpu: undefined };
		const broken = { ...automatic, model: 'broken' };
		const before = [needs.isAnswered(automatic), needs.isAnswered(broken)];
		const found = await Promise.all([needs.find(automatic), needs.find(automatic), needs.find(broken)]);
		assert.deepStrictEqual({ before, found, after: [needs.isAnswered(automatic), needs.isAnswered(broken)], changes, asked }, {
			before: [false, false], found: [{ gpu: 2 * 1024 ** 3, total: 3 * 1024 ** 3 }, { gpu: 2 * 1024 ** 3, total: 3 * 1024 ** 3 }, undefined], after: [true, true], changes: 2,
			asked: ['a --estimate-only -c 8192 --gpu 1 -y', 'broken --estimate-only -c 8192 --gpu 1 -y'],
		});
	});

	test('offers the efforts of a model, and asks for the one that was chosen', () => {
		const levels = sortEfforts(['xhigh', 'on', 'medium', 'off', 'low']);
		assert.deepStrictEqual([
			levels, sortEfforts(['on', 'off']), pickEffort(levels, 'medium'), pickEffort(['off', 'on'], 'medium'), pickEffort([], 'low'),
			thinkingParameters(undefined, 8000), thinkingParameters('off', 8000), thinkingParameters('on', 8000), thinkingParameters('low', 1000),
		], [
			['off', 'low', 'medium', 'xhigh'], ['off', 'on'], 'medium', 'off', undefined,
			{}, { thinking: { type: 'disabled' } }, { thinking: { type: 'enabled', budget_tokens: 4000 } }, { thinking: { type: 'enabled', budget_tokens: 1024 }, output_config: { effort: 'low' } },
		]);
	});

	test('tells what the context is made of', () => {
		const messages: IMessage[] = [
			{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(300) }] },
			{ role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: 'y'.repeat(600) }] },
		];
		const parts = { system: 's'.repeat(100), tools: '', summary: '', messages };
		assert.deepStrictEqual([describeSession(parts, 10_000, 500, 2000), describeSession(parts, 1000, 900, 250).slice(-2)], [
			[{ kind: 'system', tokens: 50 }, { kind: 'messages', tokens: 150 }, { kind: 'files', tokens: 300 }, { kind: 'reserved', tokens: 2000 }, { kind: 'free', tokens: 7500 }],
			[{ kind: 'reserved', tokens: 100 }, { kind: 'free', tokens: 0 }],
		]);
	});

	test('asks LM Studio again while it refuses because it starts to load a model', async () => {
		const refusal = { type: 'error', error: { type: 'api_error', message: 'Model does not exist.' } };
		const asked: string[] = [];
		const lmStudio = http.createServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on('data', chunk => chunks.push(chunk));
			request.on('end', () => {
				const body = Buffer.concat(chunks).toString('utf8');
				asked.push(body);
				const [status, answer] = body === 'missing' ? [404, { missing: true }] : body === 'broken' ? [500, { broken: true }] : asked.length < 3 ? [500, refusal] : [200, { fine: true }];
				response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
			});
		});
		await new Promise<void>(resolve => lmStudio.listen(0, '127.0.0.1', resolve));
		const adapter = new AdapterServer(`http://127.0.0.1:${(lmStudio.address() as AddressInfo).port}`);
		try {
			const url = await adapter.start();
			const ask = async (body: string) => {
				const response = await fetch(url, { method: 'POST', body, headers: { authorization: `Bearer ${adapter.token}` } });
				return `${response.status} ${await response.text()}`;
			};
			let attempts = 0;
			const abort = new AbortController();
			const refused = askPatiently(() => Promise.reject(new LoadingRefusal('Model does not exist.')), abort.signal).then(() => 'answered', () => 'stopped');
			abort.abort();
			assert.deepStrictEqual([
				await ask('hello'), await ask('missing'), await ask('broken'), asked,
				await askPatiently(async () => {
					if (++attempts < 2) {
						throw new LoadingRefusal('Model does not exist.');
					}
					return attempts;
				}),
				await refused,
				await askPatiently(() => Promise.reject(new Error('other'))).catch(error => (error as Error).message),
				isLoadingRefusal(500, JSON.stringify(refusal)), isLoadingRefusal(404, JSON.stringify(refusal)),
			], [
				'200 {"fine":true}', '404 {"missing":true}', '500 {"broken":true}', ['hello', 'hello', 'hello', 'missing', 'broken'],
				2, 'stopped', 'other', true, false,
			]);
		} finally {
			adapter.dispose();
			lmStudio.close();
			lmStudio.closeAllConnections();
		}
	});

	test('reads the results of a search and the text of a page', () => {
		const result = (href: string, title: string) => `<div class="links_main result__body"><a rel="nofollow" class="result__a" href="${href}">${title}</a><a class="result__snippet" href="x">Some <b>text</b> &amp; more</a></div>`;
		assert.deepStrictEqual([
			parseResults(`<html>${result('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&amp;rut=1', 'One &#x27;1&#39;')}${result('https://duckduckgo.com/y.js?ad=1', 'Ad')}</html>`),
			htmlToText('<head><title>T</title></head><nav>menu</nav><h1>Hello</h1><script>if (a < b) {}</script><p>One&nbsp;two<br>three</p><ul><li>a</li><li>b</li></ul>'),
			['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.1.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1'].filter(address => !isPrivateAddress(address)),
			['8.8.8.8', '172.32.0.1', '2606:4700::1111'].filter(isPrivateAddress),
		], [
			[{ title: 'One \'1\'', url: 'https://example.com/a?b=1', excerpt: 'Some text & more' }],
			'## Hello\n\nOne two\nthree\n\n- a\n- b', [], [],
		]);
	});
});
