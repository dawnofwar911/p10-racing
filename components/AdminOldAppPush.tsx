'use client';

import { useState } from 'react';
import { Card, Form, Modal, Spinner } from 'react-bootstrap';
import type { SupabaseClient } from '@supabase/supabase-js';
import HapticButton from '@/components/HapticButton';
import { triggerSuccessHaptic } from '@/lib/utils/haptics';
import { withTimeout } from '@/lib/utils/sync-queue';

export const OLD_APP_PACKAGE = 'com.p10racing.app';
// Testing-track opt-in page: players must accept this before the store page lets them install.
export const NEW_APP_URL = 'https://play.google.com/apps/testing/com.p10racing.predictions';

interface Props {
  supabase: SupabaseClient;
  onStatus: (s: { message: string; variant: string }) => void;
}

/**
 * Push only to phones still on the old app (com.p10racing.app), pointing them at the new one.
 * FCM's restricted_package_name means new-app phones never see it.
 */
export default function AdminOldAppPush({ supabase, onStatus }: Props) {
  const [title, setTitle] = useState('P10 Racing has moved');
  const [body, setBody] = useState('This version is no longer updated. Tap to get the new P10 Racing app. Your account and picks come with you.');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setConfirm(false);
    setBusy(true);
    const { error } = await withTimeout(supabase.rpc('send_broadcast_notification', {
      p_title: title.trim(),
      p_body: body.trim(),
      p_type: 'app_moved',
      p_url: NEW_APP_URL,
      p_target_package: OLD_APP_PACKAGE
    }));
    setBusy(false);
    if (error) {
      onStatus({ message: 'Old-app push error: ' + error.message, variant: 'danger' });
    } else {
      onStatus({ message: 'Sent to phones on the old app.', variant: 'success' });
      triggerSuccessHaptic();
    }
  };

  return (
    <Card className="f1-glass-card border-secondary mb-4" data-testid="admin-old-app-push">
      <div className="f1-card-header text-white">Move Players to the New App</div>
      <Card.Body className="p-3">
        <Form.Group className="mb-2">
          <Form.Label className="extra-small text-muted text-uppercase">Title</Form.Label>
          <Form.Control value={title} maxLength={60} onChange={e => setTitle(e.target.value)} className="bg-dark text-white border-secondary" />
        </Form.Group>
        <Form.Group className="mb-3">
          <Form.Label className="extra-small text-muted text-uppercase">Message</Form.Label>
          <Form.Control as="textarea" rows={3} value={body} maxLength={200} onChange={e => setBody(e.target.value)} className="bg-dark text-white border-secondary" />
        </Form.Group>
        <HapticButton haptic="medium" variant="outline-warning" className="w-100 fw-bold rounded-pill"
          disabled={busy || !title.trim() || !body.trim()} onClick={() => setConfirm(true)}>
          {busy ? <Spinner animation="border" size="sm" /> : 'SEND TO OLD APP ONLY'}
        </HapticButton>
        <div className="mt-2 extra-small text-muted text-center opacity-75">Tapping it opens the new app&apos;s tester opt-in page (their Google account must be on the testers list). Phones on the new app don&apos;t get it.</div>
      </Card.Body>
      <Modal show={confirm} onHide={() => setConfirm(false)} centered contentClassName="bg-dark border-secondary">
        <Modal.Header closeButton closeVariant="white" className="border-secondary">
          <Modal.Title className="text-white text-uppercase fs-5 fw-bold">Send to old app?</Modal.Title>
        </Modal.Header>
        <Modal.Body className="text-white opacity-75">
          <div className="fw-bold">{title}</div>
          <div className="small">{body}</div>
        </Modal.Body>
        <Modal.Footer className="border-secondary">
          <HapticButton variant="outline-light" onClick={() => setConfirm(false)} className="rounded-pill px-4">CANCEL</HapticButton>
          <HapticButton variant="warning" onClick={send} className="rounded-pill px-4 fw-bold text-dark">SEND</HapticButton>
        </Modal.Footer>
      </Modal>
    </Card>
  );
}
