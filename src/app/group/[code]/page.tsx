import { GroupOrderPage } from "@/components/GroupOrderPage";

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <GroupOrderPage code={code} />;
}
