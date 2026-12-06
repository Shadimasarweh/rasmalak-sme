'use client';

import { Suspense } from 'react';
import { RuleVersionEditor } from '@/sme/compliance/ui/staff/RuleVersionEditor';

export default function RuleVersionRoute() {
  return (
    <Suspense>
      <RuleVersionEditor />
    </Suspense>
  );
}
