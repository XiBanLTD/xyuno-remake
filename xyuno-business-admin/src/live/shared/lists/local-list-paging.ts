import { defaultTablePageSize } from "@xinyuzhou/admin-ui";
import { useState } from "react";

export function useLocalListPaging<T>(items: T[], scope: string, initialSize = defaultTablePageSize) {
  const [position, setPosition] = useState({ scope, page: 1, pageSize: initialSize });
  const pageSize = position.pageSize;
  const lastPage = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(position.scope === scope ? position.page : 1, lastPage);
  if (position.scope !== scope || position.page !== page) setPosition({ scope, page, pageSize });
  return {
    items: items.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page, pageSize, total: items.length,
      hasPrevious: page > 1, hasNext: page < lastPage,
      onPageChange: (target: number) => setPosition({scope, page:target, pageSize}),
      onPrevious: () => setPosition({ scope, page: page - 1, pageSize }),
      onNext: () => setPosition({ scope, page: page + 1, pageSize }),
      onPageSizeChange: (size: number) => setPosition({ scope, page: 1, pageSize: size }),
    },
  };
}
