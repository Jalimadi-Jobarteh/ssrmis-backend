export function pageArgs({ page, pageSize }) {
  return { skip: (page - 1) * pageSize, take: pageSize };
}
export function pageMeta({ page, pageSize }, total) {
  return { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}
