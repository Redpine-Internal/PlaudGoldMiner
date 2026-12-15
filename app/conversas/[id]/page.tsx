import { ConversationDetailView } from "@/components/conversation/ConversationDetailView";

export default async function ConversationDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ source?: string }>;
}) {
  const [{ id }, { source }] = await Promise.all([params, searchParams]);
  return <ConversationDetailView id={id} remotePlaud={source === "plaud"} />;
}
