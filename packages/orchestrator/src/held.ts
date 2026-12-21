import { Address, DeposedObject, Resource, State } from '@clay/core';

/** The object the plan or the run knows state holds at the address. */
export function objectAt(address: Address, { resources }: State): Resource {
  const key = address.toString();
  if (!Object.hasOwn(resources, key)) throw new Error(`the state holds no object at ${key}, which is a bug`);

  return resources[key];
}

/** The same for those replaces left at the address. */
export function deposedAt(address: Address, { deposed = {} }: State): DeposedObject[] {
  const key = address.toString();
  if (!Object.hasOwn(deposed, key)) throw new Error(`the state holds no deposed object at ${key}, which is a bug`);

  return deposed[key];
}
