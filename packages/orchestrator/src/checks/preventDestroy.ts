import { Address, ExpectedError, State } from '@clay/core';
import { spell } from '@clay/parser';
import { PlanAction } from '@clay/planner';

import { objectAt } from '../held';
import { ConfiguredResource } from '../plan/DesiredStateBuilder';
import { withPlace } from '../place';

/** A replace goes by the block, which is still written; a delete by the state, since the block may be gone or not name that instance. */
export function checkPreventDestroy(actions: PlanAction[], desired: ConfiguredResource[], state: State): void {
  const blocks = new Map(desired.map((resource) => [resource.address.toString(), resource]));

  for (const action of actions) {
    const at = Address.of(action);
    const address = at.toString();
    const found = blocks.get(address);

    if (action.type === 'REPLACE' && found?.preventDestroy === true) {
      const refusal = new ExpectedError(`${address} cannot be replaced: it has prevent_destroy = true. Set it to false and apply first.`);
      throw withPlace(refusal, found.block.position, spell(found.block), found.address.module);
    }

    if (action.type === 'DELETE' && !action.deposed && objectAt(at, state).preventDestroy === true)
      throw new ExpectedError(`${address} cannot be deleted: it was applied with prevent_destroy = true. To delete it, set prevent_destroy = false, apply, then delete it.`);
  }
}
