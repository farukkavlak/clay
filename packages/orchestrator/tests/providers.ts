import { kit, Provider } from '@clay/provider';

/** A provider whose calls say nothing, for a test that looks at what it is. */
export const anyProvider = (parts: Partial<Provider> = {}): Provider => ({
  name: 'any',
  resources: [],
  dataSources: [],
  getSchema: async () => ({}),
  validate: async () => {},
  plan: async (_type, request) => kit.planFromSchema({}, request),
  read: async (_type, prior) => prior,
  getDataSourceSchema: async () => ({}),
  validateDataSource: async () => {},
  readDataSource: async () => ({}),
  create: async (_type, { config }) => config,
  update: async (_type, { config }) => config,
  delete: async () => {},
  ...parts,
});
