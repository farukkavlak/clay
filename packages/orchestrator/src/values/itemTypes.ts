import { Type, types } from '@clay/provider';

/** The type of each item a type names; none for one that holds no items. */
export function itemTypes(type: Type): readonly Type[] {
  if (type.kind === 'tuple') return type.elements;
  if (type.kind === 'object') return Object.values(type.attributes);

  return 'element' in type ? [type.element] : [];
}

/** `type` with the type of each item changed, and the same names optional; `step` is the item's place, 0 for the one type of a list, set or map. */
export function mapItems(type: Type, change: (item: Type, step: string | number) => Type): Type {
  if (type.kind === 'tuple') return types.tuple(type.elements.map((element, index) => change(element, index)));
  if (type.kind === 'object')
    return types.object(Object.fromEntries(Object.entries(type.attributes).map(([name, attribute]) => [name, change(attribute, name)])), type.optional && [...type.optional]);

  return 'element' in type ? types[type.kind](change(type.element, 0)) : type;
}
