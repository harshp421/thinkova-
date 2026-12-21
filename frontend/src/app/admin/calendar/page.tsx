import { Suspense } from "react";
import { BatchWorkspace } from "../batches/Workspace";

export default function Page() {
  return (
    <Suspense>
      <BatchWorkspace calendar />
    </Suspense>
  );
}
