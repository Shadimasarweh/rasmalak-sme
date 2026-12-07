'use client';

import { Suspense } from 'react';
import { AskPage } from '@/sme/assistant/ui/AskPage';

// useSearchParams (a stored conversation to open) needs a Suspense boundary.
export default function AskRoute() {
  return (
    <Suspense>
      <AskPage />
    </Suspense>
  );
}
