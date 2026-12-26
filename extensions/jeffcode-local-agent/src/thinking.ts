/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** `off`, `on`, or how hard a model thinks before it answers, such as `low` or `high`. */
export type Effort = string;

const minBudget = 1024;
const order = ['off', 'on', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The efforts a model offers, from the lightest. With levels, `on` says nothing more than them. */
export function sortEfforts(options: readonly string[]): Effort[] {
	const levels = options.filter(option => option !== 'off' && option !== 'on');
	return options.filter(option => option !== 'on' || !levels.length).sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/** The effort that was chosen for a model, or the lightest one: thinking makes a local model much slower. */
export function pickEffort(options: readonly Effort[], chosen: Effort | undefined): Effort | undefined {
	return chosen && options.includes(chosen) ? chosen : options[0];
}

/** What to add to a request so that the model thinks as much as it is told; its thoughts are then shown. */
export function thinkingParameters(effort: Effort | undefined, maxTokens: number): object {
	if (!effort) {
		return {};
	}
	return effort === 'off' ? { thinking: { type: 'disabled' } } : {
		thinking: { type: 'enabled', budget_tokens: Math.max(minBudget, Math.floor(maxTokens / 2)) },
		...(effort === 'on' ? {} : { output_config: { effort } }),
	};
}
