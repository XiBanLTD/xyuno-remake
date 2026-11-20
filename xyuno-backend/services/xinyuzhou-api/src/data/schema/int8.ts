import { entityKind, type ColumnBaseConfig, type ColumnBuilderBaseConfig } from 'drizzle-orm';
import { PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { PgIntColumnBaseBuilder } from 'drizzle-orm/pg-core/columns/int.common';

// Same identity metadata as Drizzle's integer builders, with node-postgres int8
// string values. The built-in bigint modes coerce to number or JS bigint.
type Initial = {name:'';dataType:'string';columnType:'PgInt8String';data:string;driverParam:string;enumValues:undefined};
class PgInt8StringBuilder<T extends ColumnBuilderBaseConfig<'string','PgInt8String'>> extends PgIntColumnBaseBuilder<T> {
 static readonly [entityKind]='PgInt8StringBuilder';
 constructor(name:T['name']) { super(name,'string','PgInt8String'); }
 build(table:PgTable) { return new PgInt8String(table,this.config); }
}
class PgInt8String<T extends ColumnBaseConfig<'string','PgInt8String'>> extends PgColumn<T> {
 static readonly [entityKind]='PgInt8String';
 getSQLType() { return 'bigint'; }
 override mapFromDriverValue(value:string):string { return String(value); }
}
export const int8 = () => new PgInt8StringBuilder<Initial>('');
