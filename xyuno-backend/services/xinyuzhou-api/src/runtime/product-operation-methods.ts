import { creatorSupportMethods } from './product-operations.js';
import { adminOperationMethods } from './product-operations-admin.js';
export const operationMethods = { ...creatorSupportMethods, ...adminOperationMethods };
