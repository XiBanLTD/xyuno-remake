import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";

export function Panel({
  title: caption,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{caption}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
