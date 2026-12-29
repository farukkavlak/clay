import { types, UNKNOWN } from '@clay/provider';
import { State } from '@clay/core';
import { AttributeValue, VariableReference } from '@clay/parser';
import { givenTo } from '../values/declared';
import { Context, contextIn, moduleOf } from '../keys';
import { tryAt } from '../place';
import { ScopeManager, VariableValue } from '../config/ScopeManager';
import { RuleReader, validate } from './validations';
import { Value, valueOf } from '../values/Value';
import { unknownOf, UnresolvedReferenceError } from './UnresolvedReferenceError';

/** Reads the value of a variable for a check, a plan and an apply alike. */
export class VariableResolver {
  constructor(
    private readonly scopeManager: ScopeManager,
    private readonly referenceResolver: RuleReader & { resolveValue: (value: AttributeValue, state: State, context?: Context) => Value }
  ) {}

  /** A value that cannot be worked out, is of a wrong type or is refused by a rule is reported where it is written, not where it is read. */
  resolve({ name }: VariableReference, context: Context, state: State): Value {
    const module = moduleOf(context);
    const declared = this.scopeManager.declaredVariable(module.module(), name);
    const where = contextIn(declared.context, module);

    return tryAt(declared.position, declared.block, where, () => {
      const value = givenTo('variable', name, this.written(declared, where, state), declared, (node) => this.referenceResolver.resolveValue(node, state, where));
      validate(name, declared, value, { module, state, reader: this.referenceResolver });
      return value;
    });
  }

  /** One not known yet is still held to the variable's type and rules, as far as they can tell. */
  private written({ value }: VariableValue, where: Context, state: State): Value {
    if (value === undefined) return valueOf(types.dynamic, UNKNOWN);

    try {
      return this.referenceResolver.resolveValue(value, state, where);
    } catch (error) {
      if (!(error instanceof UnresolvedReferenceError)) throw error;
      return unknownOf(error);
    }
  }
}
