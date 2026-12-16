import { Label, VariableBlock } from '../ast';
import { Block } from '../body';
import { checkConstant } from '../checkConstant';
import { ConfigError } from '../ConfigError';
import { CALL_ARGUMENTS } from './metaArguments';
import { typedBodyOf, TypedRules } from './typedBody';

/** Checked with the label, before the body is read. */
export function checkVariableName({ value, position }: Label): void {
  if (value === 'source') throw new ConfigError('"source" cannot be a variable name: a module call reads it as the module\'s path.', position);
  if (CALL_ARGUMENTS.includes(value)) throw new ConfigError(`"${value}" cannot be a variable name: a module call keeps it for itself.`, position);
}

export const variableRules = (name: string): TypedRules => ({ label: `Variable "${name}"`, valueName: 'default', flag: 'sensitive', variable: name });

export function decodeVariable(block: Block, [name]: string[]): VariableBlock {
  const { attributes, declared, flagged, validations } = typedBodyOf(block, variableRules(name));
  // A module input replaces the default, so a reference or a call in it might never be checked.
  if (attributes.default) checkConstant(attributes.default, "A variable's default");

  return {
    type: 'Variable',
    name,
    attributes,
    ...(declared && { valueType: declared.type }),
    ...(declared?.defaults && { defaults: declared.defaults }),
    ...(flagged && { sensitive: true }),
    ...(validations.length > 0 && { validations }),
    position: block.position,
  };
}
