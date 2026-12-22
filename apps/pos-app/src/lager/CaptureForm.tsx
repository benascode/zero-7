import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, errorText } from '../api/client';
import {
  captureProduct,
  fetchCaptureFormData,
  searchProducts,
  type CaptureFormData,
  type ProductHit,
  type Variant,
} from '../api/inventory';
import {
  buildCaptureInput,
  emptyCaptureForm,
  requiredOptions,
  type CaptureFormErrors,
  type CaptureFormState,
} from './capture-form';
import { useI18n, type MessageKey } from '../i18n';

interface Props {
  /** Scanned code; empty = product without a manufacturer code. */
  code: string;
  onSaved: (variant: Variant) => void;
  onCancel: () => void;
  onSessionLost: () => void;
}

const INPUT = 'mt-1 min-h-12 w-full rounded-xl border border-line bg-white px-4';

/** Quick capture: new product or another variant of an existing one (specification section 5.1). */
export function CaptureForm({ code, onSaved, onCancel, onSessionLost }: Props) {
  const [data, setData] = useState<CaptureFormData | null>(null);
  const [form, setForm] = useState<CaptureFormState>(() => emptyCaptureForm(code, ''));
  const [errors, setErrors] = useState<CaptureFormErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { t, tr } = useI18n();

  const fail = (error: unknown) => {
    setFailure(errorText(error, tr));
    if (error instanceof ApiError && error.kind === 'forbidden') onSessionLost();
  };

  useEffect(() => {
    let active = true;
    fetchCaptureFormData()
      .then((loaded) => {
        if (!active) return;
        setData(loaded);
        // Default: the VAT category marked as default, else «Normalsatz»
        const preset =
          loaded.taxCategories.find((c) => c.isDefault) ??
          loaded.taxCategories.find((c) => c.name === 'Normalsatz');
        setForm((current) => ({ ...current, taxCategoryId: preset?.id ?? '' }));
      })
      .catch((error: unknown) => active && fail(error));
    return () => {
      active = false;
    };
    // Load only when the form opens
  }, []);

  const set = <K extends keyof CaptureFormState>(key: K, value: CaptureFormState[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFailure(null);
    const result = buildCaptureInput(form);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      onSaved(await captureProduct(result.input));
    } catch (error) {
      fail(error);
      setBusy(false);
    }
  }

  const needs = requiredOptions(form.product);
  const showSize = form.mode === 'new' || needs.size;
  const showColor = form.mode === 'new' || needs.color;

  return (
    <form
      onSubmit={submit}
      noValidate
      className="space-y-4 rounded-2xl border border-line bg-white p-4"
    >
      <div>
        <h2 className="text-lg font-semibold">{t('Artikel erfassen')}</h2>
        <p className="mt-1 text-sm tabular-nums text-muted">
          {code
            ? t('Strichcode {code}', { code })
            : t('Ohne Hersteller-Code: Ein eigener Strichcode wird vergeben.')}
        </p>
        {errors.gtin && <p className="text-sm text-bad">{tr(errors.gtin)}</p>}
      </div>

      <div className="grid grid-cols-2 gap-2" role="group" aria-label={t('Art der Erfassung')}>
        {(
          [
            ['new', 'Neuer Artikel'],
            ['existing', 'Weitere Variante'],
          ] as const
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={form.mode === mode}
            onClick={() => set('mode', mode)}
            className={`min-h-12 rounded-xl border px-2 ${form.mode === mode ? 'border-ink bg-ink text-cream' : 'border-line text-muted'}`}
          >
            {t(label)}
          </button>
        ))}
      </div>

      {form.mode === 'new' ? (
        <>
          <Field label="Name" error={errors.name}>
            {(id) => (
              <input
                id={id}
                value={form.name}
                maxLength={200}
                onChange={(e) => set('name', e.target.value)}
                className={INPUT}
              />
            )}
          </Field>
          <Field label="Kategorie" error={errors.categoryId}>
            {(id) => (
              <select
                id={id}
                value={form.categoryId}
                onChange={(e) => set('categoryId', e.target.value)}
                className={INPUT}
              >
                <option value="">{t('Bitte wählen')}</option>
                {data?.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </>
      ) : (
        <ProductPicker
          product={form.product}
          error={errors.product}
          onPick={(product) => set('product', product)}
          onError={fail}
        />
      )}

      {(showSize || showColor) && (
        <div className="grid grid-cols-2 gap-3">
          {showSize && (
            <Field label={needs.size ? 'Grösse' : 'Grösse (optional)'} error={errors.size}>
              {(id) => (
                <input
                  id={id}
                  value={form.size}
                  maxLength={40}
                  onChange={(e) => set('size', e.target.value)}
                  className={INPUT}
                />
              )}
            </Field>
          )}
          {showColor && (
            <Field label={needs.color ? 'Farbe' : 'Farbe (optional)'} error={errors.color}>
              {(id) => (
                <input
                  id={id}
                  value={form.color}
                  maxLength={40}
                  onChange={(e) => set('color', e.target.value)}
                  className={INPUT}
                />
              )}
            </Field>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="Verkaufspreis CHF" error={errors.price}>
          {(id) => (
            <input
              id={id}
              inputMode="decimal"
              placeholder="29.90"
              value={form.price}
              onChange={(e) => set('price', e.target.value)}
              className={`${INPUT} tabular-nums`}
            />
          )}
        </Field>
        <Field label="MWST">
          {(id) => (
            <select
              id={id}
              value={form.taxCategoryId}
              onChange={(e) => set('taxCategoryId', e.target.value)}
              className={INPUT}
            >
              {data?.taxCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {tr(c.name)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>

      <div role="alert" className="text-bad">
        {failure}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="min-h-14 rounded-2xl border border-line text-muted active:bg-sand"
        >
          {t('Abbrechen')}
        </button>
        <button
          type="submit"
          disabled={busy || !data}
          className="min-h-14 rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80 disabled:opacity-50"
        >
          {busy ? t('Speichern …') : t('Speichern')}
        </button>
      </div>
    </form>
  );
}

function Field({
  label,
  error,
  children,
}: {
  label: MessageKey;
  error?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  const { t, tr } = useI18n();
  return (
    <div>
      <label htmlFor={id} className="block text-sm text-muted">
        {t(label)}
      </label>
      {children(id)}
      {error && <p className="mt-1 text-sm text-bad">{tr(error)}</p>}
    </div>
  );
}

/** Picks the existing product the variant is added to. */
function ProductPicker({
  product,
  error,
  onPick,
  onError,
}: {
  product: ProductHit | null;
  error?: string;
  onPick: (product: ProductHit | null) => void;
  onError: (error: unknown) => void;
}) {
  const id = useId();
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<ProductHit[] | null>(null);
  const { t, tr } = useI18n();

  async function search() {
    if (term.trim().length < 2) return;
    try {
      setHits(await searchProducts(term.trim()));
    } catch (failure) {
      onError(failure);
    }
  }

  if (product) {
    return (
      <div>
        <p className="text-sm text-muted">{t('Artikel')}</p>
        <div className="mt-1 flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-lg font-medium">{product.name}</p>
          <button
            type="button"
            onClick={() => onPick(null)}
            className="min-h-11 rounded-xl border border-line px-3 text-sm"
          >
            {t('Ändern')}
          </button>
        </div>
        {error && <p className="mt-1 text-sm text-bad">{tr(error)}</p>}
      </div>
    );
  }

  return (
    <div>
      <label htmlFor={id} className="block text-sm text-muted">
        {t('Artikel suchen')}
      </label>
      <div className="mt-1 flex gap-2">
        <input
          id={id}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => {
            // Enter searches instead of submitting the whole form
            if (e.key === 'Enter') {
              e.preventDefault();
              void search();
            }
          }}
          placeholder={t('Name, mindestens 2 Zeichen')}
          className="min-h-12 min-w-0 flex-1 rounded-xl border border-line bg-white px-4"
        />
        <button
          type="button"
          onClick={() => void search()}
          className="min-h-12 rounded-xl border border-line px-4"
        >
          {t('Suchen')}
        </button>
      </div>
      {error && <p className="mt-1 text-sm text-bad">{tr(error)}</p>}
      {hits && hits.length === 0 && (
        <p className="mt-2 text-muted">{t('Kein Artikel gefunden.')}</p>
      )}
      {hits && hits.length > 0 && (
        <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
          {hits.map((hit) => (
            <li key={hit.id}>
              <button
                type="button"
                onClick={() => onPick(hit)}
                className="min-h-12 w-full px-4 text-left active:bg-sand"
              >
                {hit.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
