/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/whatsNew.css';
import { Codicon } from '../../../../base/common/codicons.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { releaseNotes, shouldShowNotes } from '../common/releaseNotes.js';

const whatsNewCommand = 'workbench.action.jeffcode.whatsNew';
const seenKey = 'jeffcode.whatsNew.seen';

/** Shows what changed in JeffCode, in the middle of the window. */
registerAction2(class WhatsNewAction extends Action2 {
	constructor() {
		super({ id: whatsNewCommand, title: localize2('jeffcode.whatsNew', "What's New in JeffCode"), f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const dialogService = accessor.get(IDialogService);
		const { release } = accessor.get(IProductService);
		await dialogService.prompt({
			message: release ? localize('jeffcode.whatsNew.title', "What's New in JeffCode {0}", release) : localize('jeffcode.whatsNew.titleOnly', "What's New in JeffCode"),
			buttons: [{ label: localize('jeffcode.whatsNew.close', "Got It"), run: () => { } }],
			custom: {
				icon: Codicon.gift,
				classes: ['jeffcode-whats-new'],
				markdownDetails: releaseNotes.map(notes => ({
					// The title already tells the release that is installed.
					markdown: new MarkdownString([...(notes.release === release ? [] : [`### ${notes.release}`, '']), ...notes.changes.map(change => `- ${change}`)].join('\n')),
				})),
			},
		});
	}
});

/** Shows what changed once after each update, and keeps a button to see it again. */
export class WhatsNewContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.jeffcode.whatsNew';

	constructor(
		@IStatusbarService statusbarService: IStatusbarService,
		@IProductService private readonly productService: IProductService,
		@IStorageService private readonly storageService: IStorageService,
		@IHostService private readonly hostService: IHostService,
		@ICommandService private readonly commandService: ICommandService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		const name = localize('jeffcode.whatsNew.button', "What's New");
		this._register(statusbarService.addEntry({
			name, text: `$(${Codicon.gift.id}) ${name}`, ariaLabel: name, command: whatsNewCommand,
			tooltip: productService.release ? localize('jeffcode.whatsNew.tooltip', "See what changed in JeffCode {0}", productService.release) : localize('jeffcode.whatsNew', "What's New in JeffCode"),
		}, 'jeffcode.whatsNew', StatusbarAlignment.RIGHT, Number.MIN_SAFE_INTEGER));
		this._showOnce().catch(onUnexpectedError);
	}

	private async _showOnce(): Promise<void> {
		const { release } = this.productService;
		const isFirstUse = this.storageService.isNew(StorageScope.APPLICATION);
		if (!release || this.environmentService.skipReleaseNotes) {
			return;
		}
		// Several windows may open at once after an update: only the one in use shows it.
		if (!this.hostService.hasFocus) {
			await Event.toPromise(Event.filter(this.hostService.onDidChangeFocus, hasFocus => hasFocus, this._store), this._store);
		}
		const seen = this.storageService.get(seenKey, StorageScope.APPLICATION);
		if (seen !== release) {
			this.storageService.store(seenKey, release, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		if (shouldShowNotes(release, seen, isFirstUse)) {
			await this.commandService.executeCommand(whatsNewCommand);
		}
	}
}
