'use client';

import { useState } from 'react';
import type { Activity } from '@/lib/portal/types';

export default function CarePlanActivities({ initial }: { initial: Activity[] }) {
  const [rows, setRows] = useState(() => initial.length ? initial.map(a => ({ key: a.id, title: a.title, instruction: a.instruction })) : [{ key: 'first', title: '', instruction: '' }]);
  return <div className="cp-plan-activities"><h4>Care activities</h4><p className="cp-form-note">Add each activity separately. Include the prescribed repetitions, frequency, assistance and timing in its instructions.</p>
    {rows.map((row, index) => <section className="cp-activity-editor" key={row.key} aria-label={`Activity ${index + 1}`}>
      <div className="cp-card-head"><strong>Activity {index + 1}</strong>{rows.length > 1 && <button type="button" className="cp-text-button" onClick={() => setRows(current => current.filter(r => r.key !== row.key))} aria-label={`Remove activity ${index + 1}`}>Remove</button>}</div>
      <label className="cp-field"><span>Activity title</span><input name="activity_title" required maxLength={150} defaultValue={row.title} placeholder="Name of the prescribed activity" /></label>
      <label className="cp-field"><span>Instructions</span><textarea name="activity_instruction" required maxLength={1000} rows={4} defaultValue={row.instruction} placeholder="Enter the care instructions agreed at assessment" /></label>
    </section>)}
    <button type="button" className="cp-button cp-secondary" disabled={rows.length >= 12} onClick={() => setRows(current => [...current, { key: crypto.randomUUID(), title: '', instruction: '' }])}>Add another activity</button><p className="cp-form-note">{rows.length} of 12 activities</p>
  </div>;
}
