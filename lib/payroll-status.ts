/** "Paid" describes the latest form, so a project with unpaid forms is only partly paid. */
export const payrollProjectStatus = (status: string, paid: number, requested: number) =>
  status === "paid" && paid < requested ? "partly_paid" : status;
