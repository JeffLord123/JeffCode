/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { languageName } from './language';
import { streamMessage } from './messageStream';

const maxLength = 60;
const maxExcerpt = 1500;

/** Keeps the name out of what a small model writes around it; `undefined` when there is none. */
export function cleanTitle(text: string): string | undefined {
	const line = text.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').split('\n').map(part => part.trim()).find(part => !!part && !part.endsWith(':')) ?? '';
	const title = line.replace(/^[#>*\-\s]+/, '').replace(/^(?:title|titre|name|nom|título|titel|titolo)\s*:\s*/i, '').replace(/[*_`"“”«»]/g, '').replace(/[\s.:;,]+$/, '').trim();
	if (!title) {
		return undefined;
	}
	return title.length > maxLength ? `${title.substring(0, maxLength).replace(/\s+\S*$/, '')}…` : title;
}

/** Asks the model to name a conversation. */
export async function createTitle(model: string, question: string, answer: string, language: string | undefined, canThink: boolean, signal: AbortSignal): Promise<string | undefined> {
	const result = await streamMessage({
		model, tools: [], maxTokens: 400, effort: canThink ? 'off' : undefined,
		system: `You name conversations. Reply with a name of two to six words for the conversation, ${language ? `in ${languageName(language, 'en')}` : 'in the language of the user'}, and nothing else: no quotes, no explanation. The name tells the subject, such as the page or the thing that changes.`,
		messages: [{ role: 'user', content: `The user asked:\n${question.substring(0, maxExcerpt)}\n\nThe agent answered:\n${answer.substring(0, maxExcerpt)}\n\nThe name of this conversation:` }],
	}, { text: () => { }, thinking: () => { }, toolStart: () => { } }, signal);
	return cleanTitle(result.content.map(block => block.text ?? '').join('\n'));
}
