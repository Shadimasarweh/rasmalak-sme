'use client';

import { useParams } from 'next/navigation';
import { DocumentReviewPage } from '@/sme/documents/ui/DocumentReviewPage';

export default function DocumentReviewRoute() {
  const { id } = useParams<{ id: string }>();
  return <DocumentReviewPage id={id} />;
}
