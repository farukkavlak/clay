import { Type } from '@clay/provider';

/** The type of each item a type names; none for one that holds no items. */
export function itemTypes(type: Type): readonly Type[] {
  if (type.kind === 'tuple') return type.elements;
  if (type.kind === 'object') return Object.values(type.attributes);

  return 'element' in type ? [type.element] : [];
}
