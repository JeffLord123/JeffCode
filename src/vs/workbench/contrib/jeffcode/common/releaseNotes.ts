/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';

/** What changed in a release of JeffCode, for the people who use it. */
export interface IReleaseNotes {
	readonly release: string;
	/** In Markdown, the most important first. */
	readonly changes: readonly string[];
}

/** The latest first. Each release needs an entry here: without it, nothing is shown after the update. */
export const releaseNotes: readonly IReleaseNotes[] = [
	{
		release: '0.7.7',
		changes: [
			localize('jeffcode.notes.077.queue', "**Write while the agent works.** Your messages wait above the text field of the Local Agent and leave one after the other. Change them, delete them, or send one now."),
			localize('jeffcode.notes.077.tabs', "**Move the tabs.** Drag a conversation at the top of the panel to put it where you want."),
		],
	},
	{
		release: '0.7.6',
		changes: [
			localize('jeffcode.notes.076.automatic', "**Much faster models in the Local Agent.** On the Graphics Card, \"Automatic\" now puts the whole model on the card when it has room with its context. Before, a part could stay beside it and slow everything down."),
			localize('jeffcode.notes.076.read', "**Read Only.** A new choice in the permissions of the Local Agent: it looks at your project to answer, without changing or running anything. In Chat Only, which does not see the project, it now tells you so."),
			localize('jeffcode.notes.076.project', "**The JeffCode agent knows your project** from the start: your notes for agents or your README, the main folders and the last commits."),
			localize('jeffcode.notes.076.memory', "**Graphics memory you can trust.** When you move the context slider, the settings no longer show a wrong, lower value while the memory is being measured. What a model keeps out of the card is no longer counted."),
		],
	},
	{
		release: '0.7.5',
		changes: [
			localize('jeffcode.notes.075.tabs', "**Tabs in the Local Agent.** Open several conversations at the top of the panel. Each one keeps its model and works on its own, and its tab tells when the agent works, waits for you, or has finished. They open again with your project."),
			localize('jeffcode.notes.075.recall', "**Up arrow** in the text field: brings back your previous messages, to send or change them."),
			localize('jeffcode.notes.075.undo', "**Going back** also finds the files made by the commands of the agent. It asks first, and moves them to the trash."),
			localize('jeffcode.notes.075.storage', "**Conversations under control.** The settings of the panel show how much room they take on your computer and where they are. Choose how long to keep them: always by default."),
			localize('jeffcode.notes.075.news', "**This window.** It appears once after each update. The \"What's New\" button at the bottom right opens it again."),
		],
	},
	{
		release: '0.7.4',
		changes: [
			localize('jeffcode.notes.074.files', "**Files as badges.** A file you mention with @ turns into a colored badge once it is recognized. It also works in Chat Only."),
			localize('jeffcode.notes.074.settings', "**Model settings.** Behind the gear: size of the context, share on the graphics card, and thinking."),
			localize('jeffcode.notes.074.context', "**Context usage.** The circle above the text field fills up with the conversation. Click it to see the details, or to compact."),
			localize('jeffcode.notes.074.internet', "**Internet.** Off by default. Turn it on to let the agent search the web."),
			localize('jeffcode.notes.074.counters', "**Counters.** As graphs or gauges, with the share of the local model in its own color, and the speed of the model as an animal."),
		],
	},
	{
		release: '0.7.3',
		changes: [
			localize('jeffcode.notes.073.files', "**Drop files anywhere** on the Local Agent: pictures of any usual format, PDF and text files."),
			localize('jeffcode.notes.073.undo', "**Go back** to before any of your messages, with or without the files that the agent changed since then."),
			localize('jeffcode.notes.073.language', "**Language** of the answers and of the dictation, above the text field."),
		],
	},
	{
		release: '0.7.0',
		changes: [
			localize('jeffcode.notes.070.agents', "**Local agents** on the models of LM Studio, on your computer."),
			localize('jeffcode.notes.070.sizes', "**Exact page sizes** in the browser, and measurements that stay sharp when you zoom."),
		],
	},
];

/**
 * Whether to show the notes of a release by themselves.
 * @param seen the release whose notes were shown last, missing before the notes existed.
 * @param isFirstUse whether JeffCode was just installed: nothing is new to someone who discovers it.
 */
export function shouldShowNotes(release: string | undefined, seen: string | undefined, isFirstUse: boolean): boolean {
	return !!release && release !== seen && !isFirstUse && releaseNotes.some(notes => notes.release === release);
}
