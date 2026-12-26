/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { LOCAL_AGENT_VIEW_ID } from '../common/localAgent.js';

/** Opens or closes the Local Agent panel, from the title bar next to the button of the browser. */
registerAction2(class ToggleLocalAgentAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.jeffcode.toggleLocalAgent',
			title: localize2('jeffcode.toggleLocalAgent', "Toggle Local Agent"),
			icon: Codicon.hubot,
			f1: true,
			toggled: ContextKeyExpr.has(`${LOCAL_AGENT_VIEW_ID}.visible`),
			menu: { id: MenuId.TitleBar, group: 'navigation', order: 11 },
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const viewsService = accessor.get(IViewsService);
		const container = accessor.get(IViewDescriptorService).getViewContainerByViewId(LOCAL_AGENT_VIEW_ID);
		if (container && viewsService.isViewVisible(LOCAL_AGENT_VIEW_ID)) {
			viewsService.closeViewContainer(container.id);
		} else {
			await viewsService.openView(LOCAL_AGENT_VIEW_ID, true);
		}
	}
});
