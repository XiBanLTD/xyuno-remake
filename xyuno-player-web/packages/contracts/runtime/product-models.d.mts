export function productModel<T extends string | undefined>(id:T): T extends string ? string : undefined;
