/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';

/** Follows the language of each message, rather than always using the same one. */
export const autoLanguage = 'auto';

interface ILanguage {
	/** Told to the model in the language itself, which small models follow better. */
	readonly reminder: string;
	/** Words that are frequent in this language and rare in the others. */
	readonly words: ReadonlySet<string>;
}

const languages: { readonly [code: string]: ILanguage | undefined } = {
	fr: { reminder: 'Réponds en français.', words: new Set('le les des une est dans pour pas que qui sur avec ce cette vous je nous il elle sont mais au aux du et ou fait été plus votre être'.split(' ')) },
	en: { reminder: 'Answer in English.', words: new Set('the is are and of to in for that this with you it was have not be on as i now will let all from can has been your'.split(' ')) },
	es: { reminder: 'Responde en español.', words: new Set('el los las una es en para que por con del se no está son pero más como su al lo este esta ha y he'.split(' ')) },
	de: { reminder: 'Antworte auf Deutsch.', words: new Set('der die das und ist nicht ein eine zu den mit für auf ich sie wir im von dem sind wurde auch es werden habe'.split(' ')) },
	it: { reminder: 'Rispondi in italiano.', words: new Set('il gli una è di che per non con del della sono nel ho questo questa più ma come anche dei alla e lo'.split(' ')) },
	pt: { reminder: 'Responda em português.', words: new Set('o os as uma é em para que não com do da se foi são mas mais como no na você isso este esta e ao'.split(' ')) },
	nl: { reminder: 'Antwoord in het Nederlands.', words: new Set('de het een is van en niet voor met op dat ik je zijn te aan er maar ook wordt heb deze naar'.split(' ')) },
};

/** The languages that can be chosen in the panel. */
export const languageCodes: readonly string[] = Object.keys(languages);

/** The name of a language, in the language of JeffCode or in the one of the models. */
export function languageName(code: string, locale: string): string {
	try {
		return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code;
	} catch {
		return code;
	}
}

/** What to tell a model so that it writes in a language. */
export function languageReminder(code: string): string {
	return languages[code]?.reminder ?? `Answer in ${languageName(code, 'en')}.`;
}

/** The language a text is written in, or `undefined` when it is too short or not clear. */
export function detectLanguage(text: string): string | undefined {
	const words = text.replace(/```[\s\S]*?(?:```|$)|`[^`]*`|https?:\S+|\S*[\\/]\S*/g, ' ').toLowerCase().match(/\p{L}+/gu) ?? [];
	const scores = Object.entries(languages)
		.map(([code, language]) => ({ code, score: words.filter(word => language?.words.has(word)).length }))
		.sort((a, b) => b.score - a.score);
	const [first, second] = scores;
	return first.score >= 3 && first.score >= words.length * 0.15 && first.score >= second.score * 1.3 ? first.code : undefined;
}

/**
 * The language of the system. The one Node knows is of no use here: JeffCode tells its processes
 * the language of its interface, which is English on a French computer.
 */
export async function readSystemLanguage(): Promise<string> {
	const output = process.platform === 'win32' ? await run('reg.exe', ['query', 'HKCU\\Control Panel\\International', '/v', 'LocaleName'])
		: process.platform === 'darwin' ? await run('defaults', ['read', '-g', 'AppleLocale'])
			: process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '';
	return parseLocale(output) ?? 'en';
}

/** Finds the language in `LocaleName REG_SZ fr-FR`, `fr_FR` or `fr_FR.UTF-8`. */
export function parseLocale(text: string): string | undefined {
	return /(?:^|\s)(?<language>[a-z]{2})(?:[-_][A-Za-z]+)*(?:[.@]\S*)?\s*$/.exec(text)?.groups?.language;
}

function run(file: string, args: readonly string[]): Promise<string> {
	return new Promise(resolve => execFile(file, args, { timeout: 5000, windowsHide: true }, (error, output) => resolve(error ? '' : output)));
}
