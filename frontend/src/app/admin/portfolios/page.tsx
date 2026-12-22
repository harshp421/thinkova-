import { Portfolios } from "@/components/tutor/Portfolios";
import { AdminDashboard } from "../AdminDashboard";
export default function Page() {
  return <AdminDashboard activePath="/admin/portfolios" module={<main id="main"><Portfolios admin /></main>} />;
}
