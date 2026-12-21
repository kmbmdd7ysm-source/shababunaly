import PrivateArtwork, { usePrivateTransfer } from '../components/custom/PrivateArtwork';
import type { PhotoPreview } from '../services/privateUploads';
import { saveAccountDesign, manageProof } from '../services/accountDesigns';
import type { ReactElement } from 'react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Seo from '../components/common/Seo';
import '../styles/domain-customize.css';
import '../styles/composition.css';
import StudioStage from '../components/custom/StudioStage';
import ProductionDesignEditor from '../components/custom/ProductionDesignEditor';
import CountrySelect from '../components/common/CountrySelect';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { sendFormspreeWithFiles } from '../services/formspree';
import {
  ensureOrganization,
  listSavedDesigns,
  saveCustomDesign,
  saveRoster,
} from '../services/b2b';
import { submitPublicQuote } from '../services/publicQuotes';
import {
  CUSTOM_FONTS,
  CUSTOM_NECKLINES,
  CUSTOM_PATTERNS,
  CUSTOM_PRODUCT_TYPES,
  CUSTOM_SIZES,
  DEFAULT_CUSTOM_DESIGN,
  getCustomProductType,
  normalizeRoster,
  rosterToCsv,
} from '../data/customization';
import { useCatalog } from '../context/CatalogContext';
import TurnstileWidget from '../components/security/TurnstileWidget';
import {
  autosaveDesignStudio,
  createDefaultStudio,
  createSecureDesignShare,
  normalizeStudio,
  replaceTeamLogo,
} from '../services/designStudio';
import { downloadBlob, downloadDesignDocuments } from '../utils/simplePdf';
import { parseRosterFile, ROSTER_FILE_ACCEPT } from '../utils/rosterSpreadsheet';
import { buildProductionPackage } from '../utils/designExports';
import { runProductionPreflight, type AttachedLogo } from '../services/productionPreflight';
import '../styles/studio.css';
import '../styles/domain-misc.css';
import '../styles/domain-forms.css';
import '../styles/custom-experience.css';
import ProductStep from '../components/custom/studio/ProductStep';
import ModelStep from '../components/custom/studio/ModelStep';
import DesignStep from '../components/custom/studio/DesignStep';
import RosterStep from '../components/custom/studio/RosterStep';

function asRecord(value: unknown): Record<string, unknown> {
  return (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
}

const Garment3DStage = lazy(() => import('../components/custom/Garment3DStage'));

const STEPS = [
  { key: 'product', en: 'Product', ar: 'المنتج' },
  { key: 'model', en: 'Model', ar: 'النموذج' },
  { key: 'design', en: 'Design', ar: 'التصميم' },
  { key: 'roster', en: 'Roster', ar: 'قائمة الفريق' },
  { key: 'review', en: 'Review', ar: 'المراجعة' },
  { key: 'proof', en: 'Proof', ar: 'البروفة' },
  { key: 'quote', en: 'Quote', ar: 'عرض السعر' },
];

function productTypeFromCatalog(
  slug: string | null | undefined,
  getProduct: ((slug: string) => Record<string, unknown> | undefined) | undefined,
): string | null {
  const product = slug && typeof getProduct === 'function' ? getProduct(slug) : null;
  if (!product) return null;
  const text = `${product.productType || ''} ${product.subcategory || ''}`.toLowerCase();
  if (text.includes('basketball')) return 'basketball';
  if (text.includes('short')) return 'game-shorts';
  if (text.includes('pants') || text.includes('pant')) return 'team-pants';
  if (text.includes('hoodie')) return 'hoodie';
  if (text.includes('track')) return 'tracksuit';
  if (text.includes('bag')) return 'team-bag';
  if (text.includes('sleeve')) return 'sleeve';
  if (text.includes('shoot')) return 'shooting-shirt';
  if (text.includes('practice')) return 'practice-set';
  if (text.includes('jersey')) return 'game-jersey';
  if (text.includes('padding')) return 'hoop-padding';
  return 'game-set';
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reader.onabort = () => reject(reader.error || new Error('file_read_failed'));
    reader.readAsDataURL(file);
  });
}

function readImageDimensions(
  dataUrl: string,
): Promise<{ width: number; height: number; pixelWidth?: number; pixelHeight?: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () =>
      resolve({
        width: image.naturalWidth,
        height: image.naturalHeight,
        pixelWidth: image.naturalWidth,
        pixelHeight: image.naturalHeight,
      });
    image.onerror = () => reject(new Error('invalid_image_dimensions'));
    image.src = dataUrl;
  });
}

async function sha256File(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function downloadText(filename: string, text: string, type = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function emptyPlayer(index: number): Record<string, unknown> {
  return {
    id: `player-${Date.now()}-${index}`,
    name: '',
    jerseyName: '',
    number: '',
    jerseySize: '',
    shortsSize: '',
    errors: [],
  };
}

export default function CustomizePage(): ReactElement {
  const auth = useAuth();
  return <StudioWorkspace key={auth.user?.id || 'guest'} />;
}

function StudioWorkspace(): ReactElement {
  const savedVersion = useRef(0);
  const requestKey = useRef({ fingerprint: '', key: '' });
  const previousArtwork = useRef('');
  const { getProduct, capabilities } = useCatalog();
  const { pick, lang } = useLanguage();
  const auth = useAuth();
  const userMeta = ((auth.user as { user_metadata?: Record<string, unknown> } | null)
    ?.user_metadata || {}) as Record<string, unknown>;
  const [params] = useSearchParams();
  const requestedDesignId = params.get('design');
  const initialType =
    CUSTOM_PRODUCT_TYPES.find((item) => item.key === params.get('type'))?.key ||
    productTypeFromCatalog(
      params.get('product'),
      getProduct as (slug: string) => Record<string, unknown> | undefined,
    ) ||
    DEFAULT_CUSTOM_DESIGN.productType;
  const initialProduct = getCustomProductType(initialType);
  const [step, setStep] = useState('product');
  const [modelRequested, setModelRequested] = useState(false);
  const previewApproved = import.meta.env.VITE_SHABABUNA_3D_PREVIEW === 'true';
  const [design, setDesign] = useState<Record<string, unknown>>({
    ...(DEFAULT_CUSTOM_DESIGN as Record<string, unknown>),
    productType: initialType,
    quantity: initialProduct.minimum,
    studio: createDefaultStudio(asRecord(DEFAULT_CUSTOM_DESIGN)),
  });
  const [firstPlayer] = useState(() => emptyPlayer(0));
  const [roster, commitRoster] = useState<Array<Record<string, unknown>>>([]);
  const rosterRevision = useRef(0);
  // A restored design or manual edit supersedes any file still being decoded.
  const setRoster = (next: Parameters<typeof commitRoster>[0]) => {
    rosterRevision.current += 1;
    commitRoster(next);
  };
  const [productFamily, setProductFamily] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [attachedLogo, setAttachedLogo] = useState<(AttachedLogo & { file: File }) | null>(null);
  const teamLogo = attachedLogo?.file;
  const transfer = usePrivateTransfer();
  const [preparing, setPreparing] = useState(false);
  const [contact, setContact] = useState({
    name: '',
    email: String(auth.user?.email || ''),
    phone: '',
    organization: '',
    country: 'LY',
    deadline: '',
    notes: '',
  });
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [workflowStatus, setWorkflowStatus] = useState('draft');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [pendingSubmission, setPendingSubmission] = useState<Record<string, unknown> | null>(null);
  const [autosaveState, setAutosaveState] = useState('idle');
  const [shareUrl, setShareUrl] = useState('');

  const selected = useMemo(
    () => getCustomProductType(String(design.productType || '')),
    [design.productType],
  );
  const normalizedRoster = useMemo(
    () => normalizeRoster(roster as import('../data/customization').RosterInput[]),
    [roster],
  );
  // Keep empty draft rows editable. Only validated, non-empty rows enter production.
  const editorRows = roster.length ? roster : [firstPlayer];
  const invalidPlayers = new Set(
    normalizedRoster.filter((row) => row.errors.length).map((row) => row.id),
  );
  const rosterErrors = normalizedRoster.reduce(
    (sum: number, row: { errors?: unknown[] }) => sum + (row.errors?.length || 0),
    0,
  );
  const quantityShortfall = Math.max(0, selected.minimum - Number(design.quantity || 0));
  const lockedDesign = ['proof_ready', 'approved'].includes(workflowStatus);
  const productionPreflight = useMemo(
    () =>
      runProductionPreflight({
        design: design as Record<string, unknown>,
        studio: design.studio,
        roster: normalizedRoster,
        attachedLogo,
      }),
    [design, normalizedRoster, attachedLogo],
  );
  const organizationMetadata =
    userMeta.account_type === 'organization'
      ? {
          name: String(userMeta.organization_name || contact.organization),
          type: String(userMeta.organization_type || 'club'),
        }
      : null;
  const resolveOrganization = async () =>
    organizationMetadata && auth.user?.id
      ? ensureOrganization({
          userId: String(auth.user.id),
          name: organizationMetadata.name || contact.organization,
          type: organizationMetadata.type,
          countryCode: contact.country,
        })
      : null;

  useEffect(() => {
    if (auth.user?.email)
      setContact((current) => ({
        ...current,
        email: current.email || String(auth.user?.email || ''),
      }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, [auth.user?.id]);

  useEffect(() => {
    if (!requestedDesignId || !auth.user?.id) return undefined;
    let active = true;
    listSavedDesigns(String(auth.user?.id || 'guest'))
      .then((rows) => {
        if (!active) return;
        const saved = rows.find((item) => String(item.id) === requestedDesignId);
        if (!saved) {
          setStatus(
            pick({ en: 'Saved design was not found.', ar: 'لم يتم العثور على التصميم المحفوظ.' }),
          );
          return;
        }
        savedVersion.current = Number(saved.version || 1);
        setSavedId(String(saved.id));
        setWorkflowStatus(String(saved.status || 'draft'));
        const loaded: Record<string, unknown> = {
          ...(DEFAULT_CUSTOM_DESIGN as Record<string, unknown>),
          ...((saved.design_data || {}) as Record<string, unknown>),
          id: saved.id,
          version: saved.version || 1,
        };
        const next = {
          ...loaded,
          studio: normalizeStudio(loaded.studio, loaded as Record<string, unknown>),
        };
        const names = Array.isArray(loaded.roster)
          ? loaded.roster.map((item: unknown, index: number) => {
              // Consume legacy aliases once so clearing an input cannot restore an old print value.
              const { playerName, printName, size, ...row } = asRecord(item);
              return {
                ...row,
                id: `saved-player-${index}`,
                name: row.name ?? playerName ?? '',
                jerseyName: row.jerseyName ?? printName ?? '',
                jerseySize: row.jerseySize ?? size ?? '',
                shortsSize: row.shortsSize ?? size ?? '',
              };
            })
          : [];
        setRoster(names);
        setDesign(next);
        previousArtwork.current = JSON.stringify({ ...next, roster: names });
        setStep('design');
        setStatus(pick({ en: 'Saved design loaded.', ar: 'تم فتح التصميم المحفوظ.' }));
      })
      .catch(() =>
        setStatus(
          pick({ en: 'Saved design could not be loaded.', ar: 'تعذر فتح التصميم المحفوظ.' }),
        ),
      );
    return () => {
      active = false;
    };
  }, [requestedDesignId, auth.user?.id, pick]);

  const setDesignValue = (key: string, value: unknown) =>
    setDesign((current) => ({ ...current, [key]: value }));
  const setStudio = (studio: unknown) =>
    setDesign((current) => ({
      ...current,
      studio: normalizeStudio(studio, current as Record<string, unknown>),
    }));
  useEffect(() => {
    if (!auth.user?.id || !savedId || lockedDesign || !design.studio) return undefined;
    if (savedId.startsWith('native-')) {
      const user = auth.user.id;
      const fingerprint = JSON.stringify({ ...design, roster });
      if (busy || fingerprint === previousArtwork.current) return;
      setAutosaveState('waiting');
      const timer = setTimeout(() => {
        setAutosaveState('saving');
        void saveAccountDesign(user, {
          ...design,
          id: savedId,
          roster,
          version: savedVersion.current,
        })
          .then((saved) => {
            savedVersion.current = Number(saved.version);
            previousArtwork.current = fingerprint;
            setAutosaveState('saved');
          })
          .catch(() => setAutosaveState('error'));
      }, 1400);
      return () => clearTimeout(timer);
    }
    setAutosaveState('waiting');
    const timer = setTimeout(() => {
      setAutosaveState('saving');
      void autosaveDesignStudio(
        savedId,
        design as Record<string, unknown>,
        design.studio as Record<string, unknown>,
      )
        .then(() => setAutosaveState('saved'))
        .catch(() => setAutosaveState('error'));
    }, 1400);
    return () => clearTimeout(timer);
  }, [auth.user?.id, savedId, lockedDesign, design, roster, busy]);

  const selectProduct = (key: string) => {
    const item = getCustomProductType(key);
    setDesign((current) => ({
      ...current,
      productType: key,
      quantity: Math.max(Number(current.quantity || 0), item.minimum),
    }));
    setStep('design');
    setStatus('');
  };

  const addRosterRow = () =>
    setRoster((current) => [
      ...(current.length ? current : [firstPlayer]),
      emptyPlayer(current.length + 1),
    ]);
  const updateRosterRow = (id: unknown, key: string, value: unknown) =>
    setRoster((current) =>
      (current.length ? current : [firstPlayer]).map((row) =>
        row.id === id ? { ...row, [key]: value } : row,
      ),
    );
  const removeRosterRow = (id: unknown) =>
    setRoster((current) => current.filter((row) => row.id !== id));

  const importRoster = async (file: File | null | undefined) => {
    const revision = ++rosterRevision.current;
    if (!file) return;
    try {
      const parsed = await parseRosterFile(file);
      if (revision !== rosterRevision.current) return;
      const parsedRecord =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as { players?: unknown[] })
          : null;
      const rows = Array.isArray(parsed)
        ? (parsed as Array<Record<string, unknown>>)
        : Array.isArray(parsedRecord?.players)
          ? (parsedRecord.players as Array<Record<string, unknown>>)
          : [];
      if (rows.length) setRoster(rows);
      setStatus(
        rows.length
          ? pick({
              en: `${rows.length} players imported. Review highlighted fields before submitting.`,
              ar: `تم استيراد ${rows.length} لاعبًا. راجع الحقول المميزة قبل الإرسال.`,
            })
          : pick({
              en: 'No roster rows were found in the file.',
              ar: 'لم يتم العثور على بيانات لاعبين داخل الملف.',
            }),
      );
    } catch (error) {
      if (revision !== rosterRevision.current) return;
      const code = String(error instanceof Error ? error.message : '');
      setStatus(
        pick({
          en: code.includes('too_large')
            ? 'Roster file must be under 8 MB.'
            : 'Choose a valid CSV or XLSX roster file.',
          ar: code.includes('too_large')
            ? 'يجب ألا يتجاوز ملف القائمة 8 ميجابايت.'
            : 'اختر ملف قائمة صحيحًا بصيغة CSV أو XLSX.',
        }),
      );
    }
  };

  const uploadLogo = async (file: File | null | undefined, preview?: PhotoPreview) => {
    if (!file) return;
    const allowedLogoTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
    if (!preview && (!allowedLogoTypes.has(file.type) || file.size > 2 * 1024 * 1024)) {
      setStatus(
        pick({
          en: 'Choose a PNG, JPG or WebP logo under 2 MB. SVG files are not accepted for security.',
          ar: 'اختر شعار PNG أو JPG أو WebP أقل من 2 ميجابايت. لا نقبل SVG لأسباب أمنية.',
        }),
      );
      return;
    }
    const logoPreview = preview?.url ?? (await readFileAsDataUrl(file));
    const dimensions = preview
      ? {
          width: preview.width,
          height: preview.height,
          pixelWidth: preview.width,
          pixelHeight: preview.height,
        }
      : await readImageDimensions(logoPreview);
    const logoMetadata = {
      sourceFileName: file.name,
      sourceMimeType: file.type,
      sourceBytes: file.size,
      sourceSha256: await sha256File(file),
      ...dimensions,
      vectorSourceValidated: false,
      fontLicenseStatus: 'not_applicable',
    };
    setDesign((current) =>
      replaceTeamLogo(current, { name: file.name, preview: logoPreview, metadata: logoMetadata }),
    );
    setAttachedLogo({
      file,
      sourceSha256: logoMetadata.sourceSha256,
      pixelWidth: dimensions.width,
      pixelHeight: dimensions.height,
    });
    setStatus('');
  };

  const prepareLogo = async (input: HTMLInputElement) => {
    setPreparing(true);
    try {
      await uploadLogo(input.files?.[0]);
    } catch {
      setStatus(
        pick({
          en: 'This file is not a valid image.',
          ar: 'هذا الملف ليس صورة صالحة.',
        }),
      );
    } finally {
      input.value = '';
      setPreparing(false);
    }
  };

  const removeLogo = () => {
    setAttachedLogo(null);
    setDesign((current) => replaceTeamLogo(current));
  };

  const saveDraft = async () => {
    if (!auth.user?.id) {
      setStatus(
        pick({
          en: 'Sign in to save designs securely across devices.',
          ar: 'سجّل الدخول لحفظ التصميم بأمان ومزامنته بين الأجهزة.',
        }),
      );
      return;
    }
    setBusy(true);
    setStatus('');
    try {
      const organization = await resolveOrganization();
      const organizationId = organization?.id ? String(organization.id) : null;
      const saved = await saveCustomDesign({
        userId: String(auth.user.id),
        organizationId,
        design: {
          ...design,
          roster,
          version: savedVersion.current || design.version,
          id: lockedDesign ? undefined : savedId,
        } as Record<string, unknown>,
        name: `${design.teamName || 'Team'} — ${pick(selected.label)}${lockedDesign ? ' Working Copy' : ''}`,
        status: 'draft',
      });
      savedVersion.current = Number(saved.version);
      previousArtwork.current = JSON.stringify({ ...design, roster });
      setAutosaveState('saved');
      setSavedId(String(saved.id));
      setWorkflowStatus(String(saved.status || 'draft'));
      if (
        !String(saved.id).startsWith('native-') &&
        selected.supportsRoster &&
        normalizedRoster.length
      ) {
        await saveRoster({
          userId: String(auth.user.id),
          organizationId,
          name: `${design.teamName || 'Team'} roster`,
          rows: normalizedRoster,
        });
      }
      setStatus(
        pick({
          en: 'Design saved securely to your account.',
          ar: 'تم حفظ التصميم بأمان في حسابك.',
        }),
      );
    } catch {
      setStatus(
        pick({
          en: 'The design could not be saved. Try again.',
          ar: 'تعذر حفظ التصميم. حاول مرة أخرى.',
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  const deliverQuoteEmail = async ({
    quote,
    quotePayload,
    attachments,
  }: {
    quote: Record<string, unknown>;
    quotePayload: Record<string, unknown>;
    attachments: File[];
  }) => {
    try {
      await sendFormspreeWithFiles(
        { ...quotePayload, quoteId: quote.id, quoteNumber: quote.quote_number },
        attachments,
        `Shababuna custom design request — ${String(quotePayload.organization)}`,
      );
      setPendingSubmission(null);
      return true;
    } catch {
      setPendingSubmission({ quote, quotePayload, attachments });
      return false;
    }
  };

  const submit = async (event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (busy || preparing) return;
    const uploads = teamLogo ? [teamLogo, ...files] : files;
    if (uploads.length > 5) {
      setStatus(
        pick({
          en: 'Choose up to five files including the team logo.',
          ar: 'اختر حتى خمسة ملفات بما فيها شعار الفريق.',
        }),
      );
      return;
    }
    if (uploads.length && capabilities.inbox && !capabilities.artwork) {
      setStatus(
        pick({
          en: 'Upload is temporarily unavailable. Retry before sending.',
          ar: 'تعذر الرفع مؤقتًا. حاول مجددًا قبل الإرسال.',
        }),
      );
      return;
    }
    setStatus('');
    if (quantityShortfall) {
      setStep('product');
      setStatus(
        pick({
          en: `Minimum order is ${selected.minimum}.`,
          ar: `الحد الأدنى للطلب هو ${selected.minimum}.`,
        }),
      );
      return;
    }
    if (!contact.name.trim() || !contact.email.includes('@') || !contact.organization.trim()) {
      setStep('review');
      setStatus(
        pick({
          en: 'Enter your name, organization and a valid email.',
          ar: 'أدخل الاسم والمؤسسة وبريدًا إلكترونيًا صحيحًا.',
        }),
      );
      return;
    }
    if (selected.supportsRoster && normalizedRoster.length && rosterErrors) {
      setStep('roster');
      setStatus(
        pick({
          en: 'Fix the roster errors before submitting.',
          ar: 'صحّح أخطاء قائمة الفريق قبل الإرسال.',
        }),
      );
      return;
    }
    if (!productionPreflight.readyForQuote) {
      setStep('design');
      setStatus(
        pick({
          en: `Production preflight found ${productionPreflight.blockers.length} blocking issue(s). Resolve them before requesting a quote.`,
          ar: `كشف فحص الإنتاج ${productionPreflight.blockers.length} مشكلة مانعة. أصلحها قبل طلب عرض السعر.`,
        }),
      );
      return;
    }
    if (!turnstileToken) {
      setStatus(
        pick({
          en: 'Complete the security check before submitting.',
          ar: 'أكمل فحص الأمان قبل الإرسال.',
        }),
      );
      return;
    }
    setBusy(true);
    let persistedDesignId: string | null = savedId || null;
    let rosterRecord = null;
    try {
      const organization = await resolveOrganization();
      const organizationId = organization?.id ? String(organization.id) : null;
      if (auth.user?.id) {
        const saved = await saveCustomDesign({
          userId: String(auth.user.id),
          organizationId,
          design: {
            ...design,
            roster,
            version: savedVersion.current || design.version,
            id: lockedDesign ? undefined : savedId,
          } as Record<string, unknown>,
          name: `${design.teamName || contact.organization} — ${pick(selected.label)}${lockedDesign ? ' Revision' : ''}`,
          status: 'quote_requested',
        });
        persistedDesignId = String(saved.id);
        savedVersion.current = Number(saved.version || 1);
        setSavedId(String(saved.id));
        setWorkflowStatus(String(saved.status || 'quote_requested'));
        if (
          !persistedDesignId.startsWith('native-') &&
          selected.supportsRoster &&
          normalizedRoster.length
        ) {
          rosterRecord = await saveRoster({
            userId: String(auth.user.id),
            organizationId,
            name: `${design.teamName || contact.organization} roster`,
            rows: normalizedRoster,
          });
        }
      }

      const quotePayload = {
        formType: 'custom_design_quote',
        designId: persistedDesignId,
        rosterId: rosterRecord?.id || null,
        customerName: contact.name,
        customerEmail: contact.email,
        phone: contact.phone,
        whatsapp: contact.phone,
        organization: contact.organization,
        accountType: 'team',
        country: contact.country,
        deadline: contact.deadline,
        product: selected.label.en,
        productGroup: selected.key,
        quantity: Number(design.quantity),
        design: { ...design, logoPreview: undefined },
        roster: normalizedRoster,
        notes: `${contact.notes || ''}
${design.notes || ''}`.trim(),
        requirements:
          `${contact.notes || ''}
${design.notes || ''}`.trim() || `${selected.label.en} customization`,
        paymentTerms: 'Confirmed in the approved quote',
        estimatedTimeline: 'Confirmed after production review',
        language: lang,
        productionPreflight,
      };
      const fingerprint = JSON.stringify([
        quotePayload,
        uploads.map((f) => [f.name, f.size, f.lastModified]),
      ]);
      if (requestKey.current.fingerprint !== fingerprint)
        requestKey.current = { fingerprint, key: globalThis.crypto.randomUUID() };
      const result = (await submitPublicQuote({
        payload: quotePayload,
        files: capabilities.artwork ? uploads : [],
        ...(capabilities.artwork && uploads.length ? { upload: transfer.start() } : {}),
        organizationId: organization?.id ? String(organization.id) : null,
        turnstileToken,
        idempotencyKey: requestKey.current.key,
      })) as {
        quote: Record<string, unknown>;
        persisted?: boolean;
        notification?: string;
        provider?: string;
        artworkSaved?: boolean;
        quarantined?: number;
      };
      const rosterFile = normalizedRoster.length
        ? new File([rosterToCsv(normalizedRoster)], 'shababuna-team-roster.csv', {
            type: 'text/csv',
          })
        : null;
      const attachments = [
        ...(capabilities.artwork ? files : uploads),
        ...(rosterFile ? [rosterFile] : []),
      ].slice(0, 5);
      if (result.provider === 'center_vision') {
        setPendingSubmission(null);
        setStatus(
          pick(
            result.quarantined
              ? {
                  en: `Request ${result.quote.quote_number} saved. Files awaiting security review: ${result.quarantined}.`,
                  ar: `تم حفظ الطلب ${result.quote.quote_number}. عدد الملفات بانتظار الفحص الأمني: ${result.quarantined}.`,
                }
              : uploads.length && !result.artworkSaved
                ? {
                    en: `Request ${result.quote.quote_number} saved. Files were not uploaded. Keep them for the team to review separately.`,
                    ar: `تم حفظ الطلب ${result.quote.quote_number}. الملفات ما ترفعتش. احتفظ بيها للمراجعة مع الفريق.`,
                  }
                : {
                    en: `Request ${result.quote.quote_number} saved for review.`,
                    ar: `تم حفظ الطلب ${result.quote.quote_number} للمراجعة.`,
                  },
          ),
        );
      } else if (result.persisted === false) {
        setPendingSubmission(null);
        setStatus(
          pick({
            en: `Request ${String(result.quote.quote_number || '')} was delivered by email, but the quote itself is not yet saved in the account system. Our team will follow up; do not create a duplicate.`,
            ar: `تم توصيل الطلب ${String(result.quote.quote_number || '')} بالبريد، لكن عرض السعر نفسه لم يُحفظ بعد في نظام الحسابات. سيتابع معك فريقنا؛ لا تنشئ طلبًا مكررًا.`,
          }),
        );
      } else {
        const delivered = await deliverQuoteEmail({
          quote: result.quote,
          quotePayload,
          attachments,
        });
        setStatus(
          delivered
            ? pick({
                en: `Request ${result.quote.quote_number} was saved and delivered for review.`,
                ar: `تم حفظ الطلب ${result.quote.quote_number} وإرساله للمراجعة.`,
              })
            : pick({
                en: `Request ${result.quote.quote_number} is saved securely. Email delivery is queued for retry; do not create another request.`,
                ar: `تم حفظ الطلب ${result.quote.quote_number} بأمان. تم وضع البريد في قائمة إعادة المحاولة؛ لا تنشئ طلبًا جديدًا.`,
              }),
        );
      }
      setStep('review');
    } catch (error) {
      setStatus(
        transfer.failure(error) ||
          (persistedDesignId
            ? pick({
                en: 'The design is saved, but no quote was created. Retry the review request without duplicating the design.',
                ar: 'تم حفظ التصميم، لكن لم يتم إنشاء عرض السعر. أعد محاولة طلب المراجعة دون تكرار التصميم.',
              })
            : pick({
                en: 'The request could not be saved securely. No production quote was created.',
                ar: 'تعذر حفظ الطلب بأمان. لم يتم إنشاء عرض سعر للإنتاج.',
              })),
      );
    } finally {
      transfer.finish();
      setBusy(false);
    }
  };

  return (
    <>
      <Seo
        title={pick({ en: 'Customize', ar: 'التصميم المخصص' })}
        description={pick({
          en: 'Professional online basketball uniform and team-product design studio by Shababuna.',
          ar: 'استوديو شبابنا الاحترافي لتصميم أطقم كرة السلة ومنتجات الفرق عبر الإنترنت.',
        })}
        path="/customize/advanced"
      />
      {/* ================================================================
          THE LABORATORY
          The rejected page was a masthead, a step bar, an editor column and a
          small preview beside it — a page with a widget on it. A studio is not
          a page. It is a WORKSPACE: the stage dominates and holds position
          while you work, and the tools dock beside it.

          The stage is sticky and takes the larger share of the viewport. The
          dock is the working column: identity, step register, the active
          tool's controls, and the commercial contract at its foot. There is no
          masthead pushing the work below the fold.
          ================================================================ */}
      <div className="gw-lab" data-step={step}>
        <div className="gw-lab-stage">
          <div className="gw-lab-stage-inner">
            {/* Model step: WebGL concept stage commands the viewport.
                Design+ later: 2D production editor remains available. */}
            {previewApproved && (step === 'model' || step === 'design') && (
              <button
                className="link-btn"
                type="button"
                aria-pressed={modelRequested}
                onClick={() => setModelRequested((current) => !current)}
              >
                {modelRequested
                  ? pick({ en: 'Use flat preview', ar: 'عرض التصميم المسطّح' })
                  : pick({ en: 'View 3D concept', ar: 'عرض النموذج ثلاثي الأبعاد' })}
              </button>
            )}
            {previewApproved && modelRequested && (step === 'model' || step === 'design') ? (
              <Suspense
                fallback={
                  <p className="gw-garment-help" role="status">
                    {pick({ en: 'Loading 3D stage…', ar: 'جاري تحميل المسرح ثلاثي الأبعاد…' })}
                  </p>
                }
              >
                <Garment3DStage
                  productLabel={pick(selected.label)}
                  baseColor={String(design.primary || design.primaryColor || '#1a1a1a')}
                  accentColor={String(
                    design.accent || design.secondary || design.accentColor || '#c4a35a',
                  )}
                  teamName={String(design.teamName || '')}
                  playerName={String(design.playerName || '')}
                  playerNumber={String(design.number || '00')}
                  pattern={String(design.pattern || 'solid')}
                  logoPreview={String(design.logoPreview || '') || undefined}
                />
              </Suspense>
            ) : (
              <StudioStage design={design} preflight={productionPreflight} />
            )}
          </div>

          {/* The commercial contract reads across the foot of the stage, so the
              minimum, the quantity and the terms are visible against the thing
              being designed rather than buried in a side card. */}
          <dl className="gw-lab-contract">
            <div>
              <dt>{pick({ en: 'Minimum', ar: 'الحد الأدنى' })}</dt>
              <dd className="gw-isolate-ltr">{selected.minimum}</dd>
            </div>
            <div>
              <dt>{pick({ en: 'Your quantity', ar: 'كميتك' })}</dt>
              <dd className={quantityShortfall ? 'invalid-text gw-isolate-ltr' : 'gw-isolate-ltr'}>
                {Number(design.quantity) || 0}
              </dd>
            </div>
            <div>
              <dt>{pick({ en: 'Production', ar: 'التصنيع' })}</dt>
              <dd>{pick({ en: 'Quote', ar: 'حسب العرض' })}</dd>
            </div>
            <div>
              <dt>{pick({ en: 'Terms', ar: 'الشروط' })}</dt>
              <dd>{pick({ en: 'Quote', ar: 'حسب العرض' })}</dd>
            </div>
          </dl>
        </div>

        <div className="gw-lab-dock">
          <header className="gw-lab-head">
            <p className="gw-kicker">
              {pick({ en: 'Shababuna design studio', ar: 'استوديو تصميم شبابنا' })}
            </p>
            <h1 className="gw-lab-title">
              {pick({ en: 'Customize Everything', ar: 'صمّم كل شيء' })}
            </h1>
            <p className="gw-lab-lede">
              {pick({
                en: 'Design. Roster. Proof. Quote.',
                ar: 'صمّم. أضف الفريق. راجع البروفة. اطلب السعر.',
              })}
            </p>
          </header>

          {lockedDesign && (
            <div className="notice notice--info studio-lock-notice" role="status">
              <strong>
                {workflowStatus === 'approved'
                  ? pick({ en: 'Approved design — locked', ar: 'تصميم معتمد — مقفل' })
                  : pick({
                      en: 'Proof awaiting response — original locked',
                      ar: 'البروفة بانتظار الرد — الأصل مقفل',
                    })}
              </strong>
              <p>
                {pick({
                  en: 'You may explore changes here, but saving or submitting creates a new working revision and never alters the approved/proof version.',
                  ar: 'يمكنك تجربة التعديلات هنا، لكن الحفظ أو الإرسال ينشئ نسخة عمل جديدة ولا يغيّر النسخة المعتمدة أو البروفة الأصلية.',
                })}
              </p>
            </div>
          )}

          <nav
            className="gw-lab-steps"
            aria-label={pick({ en: 'Design steps', ar: 'خطوات التصميم' })}
          >
            {STEPS.map((item, index) => (
              <button
                key={item.key}
                type="button"
                className={step === item.key ? 'active' : ''}
                onClick={() => setStep(item.key)}
              >
                <span>{String(index + 1).padStart(2, '0')}</span>
                {pick({ en: item.en, ar: item.ar })}
              </button>
            ))}
          </nav>

          <div className="gw-lab-panel">
            {step === 'product' && (
              <ProductStep
                pick={pick}
                productFamily={productFamily}
                setProductFamily={setProductFamily}
                design={design}
                selectProduct={selectProduct}
                setStep={(next: string) => setStep(next === 'design' ? 'model' : next)}
              />
            )}

            {step === 'model' && (
              <ModelStep
                pick={pick}
                onBack={() => setStep('product')}
                onContinue={() => setStep('design')}
                stage={
                  <p className="gw-toolbench-lede">
                    {pick({
                      en: 'Drag to rotate. Scroll to zoom.',
                      ar: 'اسحب للدوران. مرّر للتكبير.',
                    })}
                  </p>
                }
              />
            )}

            {step === 'design' && (
              <DesignStep
                supportsRoster={selected.supportsRoster}
                pick={pick}
                busy={busy || preparing}
                onSave={() => saveDraft()}
                onBack={() => setStep('model')}
                onContinue={() => setStep(selected.supportsRoster ? 'roster' : 'review')}
              >
                <div className="gw-toolbench-grid design-control-grid">
                  <label>
                    <span>{pick({ en: 'Product', ar: 'المنتج' })}</span>
                    <select
                      value={String(design.productType || '')}
                      onChange={(event) => selectProduct(event.target.value)}
                    >
                      {CUSTOM_PRODUCT_TYPES.map((item) => (
                        <option key={item.key} value={item.key}>
                          {pick(item.label)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>{pick({ en: 'Order quantity', ar: 'كمية الطلب' })}</span>
                    <input
                      type="number"
                      min={selected.minimum}
                      value={String(design.quantity ?? '')}
                      onChange={(event) =>
                        setDesignValue('quantity', Math.max(0, Number(event.target.value)))
                      }
                    />
                    <small>
                      {pick({
                        en: `Minimum ${selected.minimum}`,
                        ar: `الحد الأدنى ${selected.minimum}`,
                      })}
                    </small>
                  </label>
                  <label>
                    <span>{pick({ en: 'Version', ar: 'النسخة' })}</span>
                    <select
                      value={String(design.variant ?? '')}
                      onChange={(event) => setDesignValue('variant', event.target.value)}
                    >
                      <option value="home">{pick({ en: 'Home', ar: 'الأساسي' })}</option>
                      <option value="away">{pick({ en: 'Away', ar: 'الاحتياطي' })}</option>
                      <option value="third">{pick({ en: 'Third', ar: 'الثالث' })}</option>
                    </select>
                  </label>
                  <label>
                    <span>{pick({ en: 'Pattern', ar: 'النمط' })}</span>
                    <select
                      value={String(design.pattern ?? '')}
                      onChange={(event) => setDesignValue('pattern', event.target.value)}
                    >
                      {CUSTOM_PATTERNS.map((item) => (
                        <option key={item.key} value={item.key}>
                          {pick(item.label)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {['uniform', 'jersey', 'shirt'].includes(selected.preview) && (
                    <label>
                      <span>{pick({ en: 'Neckline', ar: 'قصة الرقبة' })}</span>
                      <select
                        value={String(design.neckline ?? '')}
                        onChange={(event) => setDesignValue('neckline', event.target.value)}
                      >
                        {CUSTOM_NECKLINES.map((item) => (
                          <option key={item.key} value={item.key}>
                            {pick(item.label)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    <span>{pick({ en: 'Number font', ar: 'خط الأرقام' })}</span>
                    <select
                      value={String(design.font ?? '')}
                      onChange={(event) => setDesignValue('font', event.target.value)}
                    >
                      {CUSTOM_FONTS.map((item) => (
                        <option key={item.key} value={item.key}>
                          {pick(item.label)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="design-colour-grid">
                  <label>
                    <span>{pick({ en: 'Primary', ar: 'الأساسي' })}</span>
                    <input
                      type="color"
                      value={String(design.primary ?? '')}
                      onChange={(event) => setDesignValue('primary', event.target.value)}
                    />
                  </label>
                  <label>
                    <span>{pick({ en: 'Secondary', ar: 'الثانوي' })}</span>
                    <input
                      type="color"
                      value={String(design.secondary ?? '')}
                      onChange={(event) => setDesignValue('secondary', event.target.value)}
                    />
                  </label>
                  <label>
                    <span>{pick({ en: 'Accent', ar: 'الإضافي' })}</span>
                    <input
                      type="color"
                      value={String(design.accent ?? '')}
                      onChange={(event) => setDesignValue('accent', event.target.value)}
                    />
                  </label>
                </div>
                <div className="design-copy-grid">
                  <label>
                    <span>{pick({ en: 'Team name', ar: 'اسم الفريق' })}</span>
                    <input
                      value={String(design.teamName ?? '')}
                      onChange={(event) =>
                        setDesignValue('teamName', event.target.value.toUpperCase().slice(0, 18))
                      }
                    />
                  </label>
                  <label>
                    <span>{pick({ en: 'Player name', ar: 'اسم اللاعب' })}</span>
                    <input
                      value={String(design.playerName ?? '')}
                      onChange={(event) =>
                        setDesignValue('playerName', event.target.value.toUpperCase().slice(0, 14))
                      }
                    />
                  </label>
                  <label>
                    <span>{pick({ en: 'Number', ar: 'الرقم' })}</span>
                    <input
                      inputMode="numeric"
                      value={String(design.number ?? '')}
                      onChange={(event) =>
                        setDesignValue('number', event.target.value.replace(/\D/g, '').slice(0, 2))
                      }
                    />
                  </label>
                  <label>
                    <span>{pick({ en: 'Sponsor', ar: 'الراعي' })}</span>
                    <input
                      value={String(design.sponsorName ?? '')}
                      onChange={(event) =>
                        setDesignValue('sponsorName', event.target.value.toUpperCase().slice(0, 22))
                      }
                    />
                  </label>
                </div>
                <div className="design-upload-grid">
                  {capabilities.artwork ? (
                    <PrivateArtwork
                      label={pick({ en: 'Team logo', ar: 'شعار الفريق' })}
                      busy={busy || lockedDesign}
                      onPreparing={setPreparing}
                      files={teamLogo ? [teamLogo] : []}
                      onChange={async ([file], preview) => {
                        if (file && preview) await uploadLogo(file, preview);
                        else removeLogo();
                      }}
                    />
                  ) : (
                    <label className="custom-upload">
                      <span>{pick({ en: 'Upload team logo', ar: 'ارفع شعار الفريق' })}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                        disabled={busy || preparing}
                        onChange={(event) => {
                          void prepareLogo(event.currentTarget);
                        }}
                      />
                      <small>
                        {String(design.logoName || '') ||
                          pick({
                            en: 'PNG, JPG or WebP · max 2 MB',
                            ar: 'PNG أو JPG أو WebP · بحد أقصى 2 ميجابايت',
                          })}
                      </small>
                    </label>
                  )}
                  <label className="field">
                    <span>{pick({ en: 'Production notes', ar: 'ملاحظات الإنتاج' })}</span>
                    <textarea
                      rows={4}
                      value={String(design.notes ?? '')}
                      onChange={(event) =>
                        setDesignValue('notes', event.target.value.slice(0, 1200))
                      }
                    />
                  </label>
                </div>
                <div className="gw-layer-console">
                  {/* Undo must never restore artwork whose file was removed or replaced. */}
                  <ProductionDesignEditor
                    key={String(asRecord(design.logoMetadata).sourceSha256 || 'no-team-logo')}
                    design={design}
                    value={design.studio || createDefaultStudio(design)}
                    onChange={setStudio}
                    readOnly={lockedDesign}
                  />
                </div>
                <div className="production-document-actions">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      const docs = downloadDesignDocuments({
                        design: design as Record<string, unknown>,
                        studio: (design.studio || createDefaultStudio(design)) as Record<
                          string,
                          unknown
                        >,
                        productLabel: pick(selected.label),
                        roster: normalizedRoster,
                        reference: savedId || 'DRAFT',
                      });
                      if (docs.proof)
                        downloadBlob(
                          docs.proof,
                          `shababuna-design-proof-${savedId || 'draft'}.pdf`,
                        );
                    }}
                  >
                    {pick({ en: 'Download Proof PDF', ar: 'تحميل بروفة PDF' })}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      const docs = downloadDesignDocuments({
                        design: design as Record<string, unknown>,
                        studio: (design.studio || createDefaultStudio(design)) as Record<
                          string,
                          unknown
                        >,
                        productLabel: pick(selected.label),
                        roster: normalizedRoster,
                        reference: savedId || 'DRAFT',
                      });
                      if (docs.tech)
                        downloadBlob(docs.tech, `shababuna-tech-pack-${savedId || 'draft'}.pdf`);
                    }}
                  >
                    {pick({ en: 'Download Tech Pack', ar: 'تحميل ملف التصنيع' })}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      downloadBlob(
                        buildProductionPackage({
                          design: design as Record<string, unknown>,
                          studio: (design.studio || createDefaultStudio(design)) as {
                            layers?: Array<Record<string, unknown>>;
                          },
                          productLabel: pick(selected.label),
                          roster: normalizedRoster,
                          reference: savedId || 'DRAFT',
                        }),
                        `shababuna-production-${savedId || 'draft'}.zip`,
                      )
                    }
                  >
                    {pick({ en: 'Production Artwork ZIP', ar: 'حزمة ملفات الإنتاج ZIP' })}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={
                      !savedId ||
                      !auth.user?.id ||
                      busy ||
                      (savedId.startsWith('native-') &&
                        ['waiting', 'saving', 'error'].includes(autosaveState))
                    }
                    onClick={() => {
                      void (async () => {
                        try {
                          const url = savedId?.startsWith('native-')
                            ? await manageProof(
                                String(auth.user?.id),
                                savedId,
                                savedVersion.current,
                                'share',
                              )
                            : await createSecureDesignShare(String(savedId || ''), 'comment', 168);
                          setShareUrl(url);
                          // The read-only link stays available for manual copying.
                          setStatus('');
                          if (!navigator.clipboard?.writeText) return;
                          try {
                            await navigator.clipboard.writeText(url);
                          } catch {
                            return;
                          }
                          setStatus(
                            pick({
                              en: 'Secure design link copied. It expires in seven days.',
                              ar: 'تم نسخ رابط التصميم الآمن. تنتهي صلاحيته خلال سبعة أيام.',
                            }),
                          );
                        } catch (error) {
                          setStatus(
                            error instanceof Error && error.message === 'invalid_link'
                              ? pick({
                                  en: 'Reload this design and try again.',
                                  ar: 'أعد فتح التصميم ثم حاول مرة أخرى.',
                                })
                              : pick({
                                  en: 'Save the design and sign in before creating a secure link.',
                                  ar: 'احفظ التصميم وسجّل الدخول قبل إنشاء رابط آمن.',
                                }),
                          );
                        }
                      })();
                    }}
                  >
                    {pick({ en: 'Secure Share Link', ar: 'رابط مشاركة آمن' })}
                  </button>
                  {savedId?.startsWith('native-') && auth.user?.id && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        void manageProof(
                          String(auth.user?.id),
                          savedId,
                          savedVersion.current,
                          'revoke',
                        )
                          .then(() => {
                            setShareUrl('');
                            setStatus(
                              pick({ en: 'Shared link revoked.', ar: 'أُلغي رابط المشاركة.' }),
                            );
                          })
                          .catch(() =>
                            setStatus(
                              pick({
                                en: 'Reload this design and try again.',
                                ar: 'أعد فتح التصميم ثم حاول مرة أخرى.',
                              }),
                            ),
                          );
                      }}
                    >
                      {pick({ en: 'Revoke link', ar: 'إلغاء رابط المشاركة' })}
                    </button>
                  )}
                  <span className={`autosave-state autosave-state--${String(autosaveState)}`}>
                    {autosaveState === 'saving'
                      ? pick({ en: 'Autosaving…', ar: 'حفظ تلقائي…' })
                      : autosaveState === 'saved'
                        ? pick({ en: 'Saved to cloud', ar: 'محفوظ سحابيًا' })
                        : autosaveState === 'error'
                          ? pick({ en: 'Autosave unavailable', ar: 'تعذر الحفظ التلقائي' })
                          : ''}
                  </span>
                </div>
                {shareUrl && (
                  <input
                    className="secure-share-output"
                    readOnly
                    value={String(shareUrl)}
                    aria-label={pick({
                      en: 'Secure design share link',
                      ar: 'رابط مشاركة التصميم الآمن',
                    })}
                  />
                )}
              </DesignStep>
            )}

            {step === 'roster' && (
              <RosterStep
                pick={pick}
                hasErrors={Boolean(rosterErrors)}
                onBack={() => setStep('design')}
                onContinue={() => setStep('review')}
              >
                <div className="gw-roster-actions roster-actions">
                  <label className="btn-secondary file-button">
                    {pick({ en: 'Import CSV/XLSX', ar: 'استيراد CSV/XLSX' })}
                    <input
                      type="file"
                      accept={ROSTER_FILE_ACCEPT}
                      onChange={(event) => {
                        void importRoster(event.target.files?.[0]);
                      }}
                    />
                  </label>
                  <button
                    className="btn-secondary"
                    type="button"
                    onClick={() => downloadText('shababuna-roster-template.csv', rosterToCsv([]))}
                  >
                    {pick({ en: 'Template', ar: 'النموذج' })}
                  </button>
                </div>
                <div className="roster-table-wrap">
                  <table className="roster-table">
                    <thead>
                      <tr>
                        <th>{pick({ en: 'Player', ar: 'اللاعب' })}</th>
                        <th>{pick({ en: 'Print Name', ar: 'اسم الطباعة' })}</th>
                        <th>#</th>
                        <th>{pick({ en: 'Jersey', ar: 'السيريا' })}</th>
                        <th>{pick({ en: 'Shorts', ar: 'الشورت' })}</th>
                        <th>
                          <span className="sr-only">
                            {pick({ en: 'Actions', ar: 'الإجراءات' })}
                          </span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {editorRows.map((source, index) => {
                        const invalid = invalidPlayers.has(String(source.id));
                        return (
                          <tr key={String(source.id)} className={invalid ? 'invalid' : ''}>
                            <td>
                              <input
                                aria-label={`${pick({ en: 'Player name', ar: 'اسم اللاعب' })} ${index + 1}`}
                                value={String(source.name ?? '')}
                                onChange={(event) =>
                                  updateRosterRow(source.id, 'name', event.target.value)
                                }
                              />
                            </td>
                            <td>
                              <input
                                aria-label={`${pick({ en: 'Print name', ar: 'اسم الطباعة' })} ${index + 1}`}
                                value={String(source.jerseyName ?? '')}
                                onChange={(event) =>
                                  updateRosterRow(
                                    source.id,
                                    'jerseyName',
                                    event.target.value.toUpperCase().slice(0, 18),
                                  )
                                }
                              />
                            </td>
                            <td>
                              <input
                                inputMode="numeric"
                                aria-label={`${pick({ en: 'Player number', ar: 'رقم اللاعب' })} ${index + 1}`}
                                value={String(source.number ?? '')}
                                onChange={(event) =>
                                  updateRosterRow(
                                    source.id,
                                    'number',
                                    event.target.value.replace(/\D/g, '').slice(0, 2),
                                  )
                                }
                              />
                            </td>
                            <td>
                              <select
                                aria-label={`${pick({ en: 'Jersey size', ar: 'مقاس القميص' })} ${index + 1}`}
                                value={String(source.jerseySize ?? '')}
                                onChange={(event) =>
                                  updateRosterRow(source.id, 'jerseySize', event.target.value)
                                }
                              >
                                <option value="">—</option>
                                {CUSTOM_SIZES.map((size) => (
                                  <option key={size}>{size}</option>
                                ))}
                              </select>
                            </td>
                            <td>
                              <select
                                aria-label={`${pick({ en: 'Shorts size', ar: 'مقاس الشورت' })} ${index + 1}`}
                                value={String(source.shortsSize ?? '')}
                                onChange={(event) =>
                                  updateRosterRow(source.id, 'shortsSize', event.target.value)
                                }
                              >
                                <option value="">—</option>
                                {CUSTOM_SIZES.map((size) => (
                                  <option key={size}>{size}</option>
                                ))}
                              </select>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="roster-remove"
                                onClick={() => removeRosterRow(source.id)}
                                aria-label={`${pick({ en: 'Remove player', ar: 'إزالة اللاعب' })} ${index + 1}`}
                              >
                                ×
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="roster-summary">
                  <button type="button" className="btn-secondary" onClick={addRosterRow}>
                    + {pick({ en: 'Add Player', ar: 'إضافة لاعب' })}
                  </button>
                  <span>
                    {normalizedRoster.length} {pick({ en: 'players', ar: 'لاعب' })} ·{' '}
                    {rosterErrors
                      ? `${rosterErrors} ${pick({ en: 'issues', ar: 'ملاحظات' })}`
                      : pick({ en: 'Validated', ar: 'تم التحقق' })}
                  </span>
                </div>
              </RosterStep>
            )}

            {step === 'review' && (
              <section aria-labelledby="custom-review-title">
                <p className="section-label">{pick({ en: '04 — REVIEW', ar: '04 — المراجعة' })}</p>
                <h2 id="custom-review-title" className="section-title">
                  {pick({ en: 'Production review request', ar: 'طلب مراجعة الإنتاج' })}
                </h2>
                <div className="review-facts">
                  <article>
                    <span>{pick({ en: 'Product', ar: 'المنتج' })}</span>
                    <strong>{pick(selected.label)}</strong>
                  </article>
                  <article>
                    <span>{pick({ en: 'Quantity', ar: 'الكمية' })}</span>
                    <strong>{Number(design.quantity) || 0}</strong>
                  </article>
                  <article>
                    <span>{pick({ en: 'Timeline', ar: 'المدة' })}</span>
                    <strong>{pick({ en: 'Confirmed in quote', ar: 'تُحدد في العرض' })}</strong>
                  </article>
                  <article>
                    <span>{pick({ en: 'Payment', ar: 'الدفع' })}</span>
                    <strong>{pick({ en: 'Confirmed in quote', ar: 'تُحدد في العرض' })}</strong>
                  </article>
                </div>
                <div
                  className={`notice ${productionPreflight.readyForQuote ? 'notice--success' : 'notice--error'}`}
                  role="status"
                >
                  <strong>
                    {productionPreflight.readyForQuote
                      ? pick({
                          en: 'Digital production preflight passed',
                          ar: 'نجح فحص الإنتاج الرقمي',
                        })
                      : pick({ en: 'Production preflight blocked', ar: 'فحص الإنتاج متوقف' })}
                  </strong>
                  <p>
                    {pick({
                      en: `${productionPreflight.blockers.length} blockers · ${productionPreflight.warnings.length} review notes. Factory proof approval remains mandatory before manufacturing.`,
                      ar: `${productionPreflight.blockers.length} مشاكل مانعة · ${productionPreflight.warnings.length} ملاحظات مراجعة. يبقى اعتماد بروفة المصنع إلزاميًا قبل التصنيع.`,
                    })}
                  </p>
                  {productionPreflight.blockers.length > 0 && (
                    <ul>
                      {productionPreflight.blockers.map((item) => (
                        <li key={`${item.code}-${item.detail}`}>
                          {item.code}: {item.detail}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <form
                  className="quote-form studio-review-form"
                  onSubmit={(event) => {
                    void submit(event);
                  }}
                >
                  <div className="field-row">
                    <label className="field">
                      <span>{pick({ en: 'Name', ar: 'الاسم' })}</span>
                      <input
                        required
                        autoComplete="name"
                        value={contact.name}
                        onChange={(event) => setContact({ ...contact, name: event.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>{pick({ en: 'Organization', ar: 'النادي أو المؤسسة' })}</span>
                      <input
                        required
                        autoComplete="organization"
                        value={contact.organization}
                        onChange={(event) =>
                          setContact({ ...contact, organization: event.target.value })
                        }
                      />
                    </label>
                  </div>
                  <div className="field-row">
                    <label className="field">
                      <span>{pick({ en: 'Email', ar: 'البريد الإلكتروني' })}</span>
                      <input
                        required
                        type="email"
                        autoComplete="email"
                        value={contact.email}
                        onChange={(event) => setContact({ ...contact, email: event.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>{pick({ en: 'Phone / WhatsApp', ar: 'الهاتف / واتساب' })}</span>
                      <input
                        autoComplete="tel"
                        value={contact.phone}
                        onChange={(event) => setContact({ ...contact, phone: event.target.value })}
                      />
                    </label>
                  </div>
                  <div className="field-row">
                    <label className="field">
                      <span>{pick({ en: 'Country', ar: 'الدولة' })}</span>
                      <CountrySelect
                        value={contact.country}
                        onChange={(country) => setContact({ ...contact, country })}
                      />
                    </label>
                    <label className="field">
                      <span>{pick({ en: 'Needed by', ar: 'الموعد المطلوب' })}</span>
                      <input
                        type="date"
                        value={contact.deadline}
                        onChange={(event) =>
                          setContact({ ...contact, deadline: event.target.value })
                        }
                      />
                    </label>
                  </div>
                  {capabilities.artwork ? (
                    <>
                      {teamLogo && (
                        <p>
                          {pick({ en: 'Team logo', ar: 'شعار الفريق' })} ·{' '}
                          <bdi>{teamLogo.name}</bdi>
                        </p>
                      )}
                      <PrivateArtwork
                        label={pick({
                          en: 'Logos, references or size sheets',
                          ar: 'الشعارات والمراجع وجداول المقاسات',
                        })}
                        multiple
                        files={files}
                        busy={busy}
                        onPreparing={setPreparing}
                        onChange={(items) => setFiles(items)}
                      />
                    </>
                  ) : (
                    <>
                      {' '}
                      <label className="custom-upload">
                        <span>
                          {pick({
                            en: 'Additional logos, references or ready design files',
                            ar: 'شعارات أو مراجع أو ملفات تصميم إضافية',
                          })}
                        </span>
                        <input
                          type="file"
                          multiple
                          disabled={capabilities.inbox && !capabilities.artwork}
                          accept=".jpg,.jpeg,.png,.webp,.pdf,.csv,.xlsx,image/jpeg,image/png,image/webp,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                          onChange={(event) =>
                            setFiles((current) =>
                              [...current, ...Array.from(event.target.files || [])]
                                .filter(
                                  (file) =>
                                    [
                                      'image/jpeg',
                                      'image/png',
                                      'image/webp',
                                      'application/pdf',
                                      'text/csv',
                                      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                                    ].includes(file.type) && file.size <= 2 * 1024 * 1024,
                                )
                                .slice(0, 5),
                            )
                          }
                        />
                        <small>
                          {files.length
                            ? files.map((file) => file.name).join(' · ')
                            : capabilities.inbox && !capabilities.artwork
                              ? pick({
                                  en: 'File uploads are closed. You can still request a quote.',
                                  ar: 'رفع الملفات متوقف. تقدر تطلب عرض سعر.',
                                })
                              : pick({
                                  en: 'Up to five files · 3 MB total',
                                  ar: 'حتى خمسة ملفات · 3 ميغابايت إجمالاً',
                                })}
                        </small>
                      </label>
                      {teamLogo && (
                        <button type="button" disabled={busy || preparing} onClick={removeLogo}>
                          {pick({ en: 'Remove logo', ar: 'إزالة الشعار' })} ·{' '}
                          <bdi>{teamLogo.name}</bdi>
                        </button>
                      )}
                      {files.map((file, index) => (
                        <button
                          key={index}
                          type="button"
                          onClick={() =>
                            setFiles((current) => current.filter((_, i) => i !== index))
                          }
                        >
                          {pick({ en: 'Remove', ar: 'إزالة' })} {file.name}
                        </button>
                      ))}
                    </>
                  )}
                  <label className="field">
                    <span>{pick({ en: 'Final notes', ar: 'الملاحظات النهائية' })}</span>
                    <textarea
                      rows={5}
                      value={contact.notes}
                      onChange={(event) => setContact({ ...contact, notes: event.target.value })}
                    />
                  </label>
                  <div className="review-consent">
                    <strong>{pick({ en: 'Before production', ar: 'قبل التصنيع' })}</strong>
                    <p>
                      {pick({
                        en: 'Shababuna confirms price, shipping, timeline and payment terms in the approved quote, then sends a final proof. Production begins only after proof approval and the required payment is confirmed.',
                        ar: 'تؤكد شبابنا السعر والشحن والمدة وشروط الدفع في عرض السعر المعتمد ثم ترسل البروفة النهائية. يبدأ التصنيع فقط بعد اعتماد البروفة وتأكيد الدفعة المطلوبة.',
                      })}
                    </p>
                  </div>
                  <TurnstileWidget
                    onToken={setTurnstileToken}
                    language={lang}
                    optionalWhenUnconfigured
                  />
                  {transfer.status}
                  <button
                    className="btn-primary block"
                    disabled={busy || preparing || !productionPreflight.readyForQuote}
                  >
                    {busy
                      ? pick({ en: 'Sending…', ar: 'جاري الإرسال…' })
                      : pick({ en: 'Send Production Review', ar: 'إرسال لمراجعة الإنتاج' })}
                  </button>
                </form>
                <div className="studio-actions">
                  <button
                    className="gw-btn gw-btn--secondary"
                    type="button"
                    onClick={() => setStep('roster')}
                  >
                    {pick({ en: 'Back', ar: 'رجوع' })}
                  </button>
                  <button
                    className="gw-btn gw-btn--primary"
                    type="button"
                    onClick={() => setStep('proof')}
                  >
                    {pick({ en: 'Continue to Proof', ar: 'متابعة إلى البروفة' })}
                  </button>
                </div>
              </section>
            )}

            {step === 'proof' && (
              <section aria-labelledby="custom-proof-title">
                <p className="gw-kicker">{pick({ en: 'Proof', ar: 'البروفة' })}</p>
                <h2 id="custom-proof-title" className="section-title">
                  {pick({ en: 'Proof before production', ar: 'البروفة قبل التصنيع' })}
                </h2>
                <p>
                  {pick({
                    en: 'Download the concept package for your records. Factory proof approval is a separate gate — CONCEPT and FACTORY APPROVED are never the same status.',
                    ar: 'حمّل حزمة المفهوم لسجلاتك. اعتماد بروفة المصنع بوابة منفصلة — المفهوم واعتماد المصنع ليسا الحالة نفسها.',
                  })}
                </p>
                <div className="studio-actions">
                  <button
                    className="gw-btn gw-btn--secondary"
                    type="button"
                    onClick={() => {
                      const docs = downloadDesignDocuments({
                        design: design as Record<string, unknown>,
                        studio: (design.studio || createDefaultStudio(design)) as Record<
                          string,
                          unknown
                        >,
                        productLabel: pick(selected.label),
                        roster: normalizedRoster,
                        reference: savedId || 'DRAFT',
                      });
                      if (docs.proof)
                        downloadBlob(docs.proof, `shababuna-concept-${savedId || 'draft'}.pdf`);
                    }}
                  >
                    {pick({ en: 'Download concept pack', ar: 'تحميل حزمة المفهوم' })}
                  </button>
                  <button
                    className="gw-btn gw-btn--primary"
                    type="button"
                    onClick={() => setStep('quote')}
                  >
                    {pick({ en: 'Continue to Quote', ar: 'متابعة إلى عرض السعر' })}
                  </button>
                </div>
              </section>
            )}

            {step === 'quote' && (
              <section aria-labelledby="custom-quote-title">
                <p className="gw-kicker">{pick({ en: 'Quote', ar: 'عرض السعر' })}</p>
                <h2 id="custom-quote-title" className="section-title">
                  {pick({ en: 'Send the quote request', ar: 'أرسل طلب عرض السعر' })}
                </h2>
                <p>
                  {pick({
                    en: 'Return to Review to confirm contact details and submit the production review request. Your design and roster stay saved across steps.',
                    ar: 'ارجع إلى المراجعة لتأكيد بيانات التواصل وإرسال طلب مراجعة الإنتاج. يبقى التصميم وقائمة الفريق محفوظين عبر الخطوات.',
                  })}
                </p>
                <div className="studio-actions">
                  <button
                    className="gw-btn gw-btn--secondary"
                    type="button"
                    onClick={() => setStep('proof')}
                  >
                    {pick({ en: 'Back', ar: 'رجوع' })}
                  </button>
                  <button
                    className="gw-btn gw-btn--primary"
                    type="button"
                    onClick={() => setStep('review')}
                  >
                    {pick({ en: 'Open Review & submit', ar: 'افتح المراجعة وأرسل' })}
                  </button>
                </div>
              </section>
            )}

            {status && (
              <p className="form-status studio-status" role="status">
                {status}
              </p>
            )}
            {pendingSubmission && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => {
                  void (async () => {
                    if (!pendingSubmission) return;
                    setBusy(true);
                    const current = pendingSubmission;
                    const delivered = await deliverQuoteEmail({
                      quote: (current.quote || {}) as Record<string, unknown>,
                      quotePayload: (current.quotePayload || {}) as Record<string, unknown>,
                      attachments: Array.isArray(current.attachments)
                        ? (current.attachments as File[])
                        : [],
                    });
                    setStatus(
                      delivered
                        ? pick({
                            en: `Email delivery confirmed for ${String((current.quote as Record<string, unknown> | undefined)?.quote_number || '')}.`,
                            ar: `تم تأكيد إرسال البريد للطلب ${String((current.quote as Record<string, unknown> | undefined)?.quote_number || '')}.`,
                          })
                        : pick({
                            en: `Request ${String((current.quote as Record<string, unknown> | undefined)?.quote_number || '')} remains saved. Email will be retried automatically.`,
                            ar: `الطلب ${String((current.quote as Record<string, unknown> | undefined)?.quote_number || '')} ما زال محفوظًا. ستتم إعادة محاولة البريد تلقائيًا.`,
                          }),
                    );
                    setBusy(false);
                  })();
                }}
              >
                {pick({ en: 'Retry email notification', ar: 'إعادة محاولة إشعار البريد' })}
              </button>
            )}
          </div>

          <div className="gw-lab-foot">
            {selected.madeInUSA && (
              <p className="made-in-usa-note">
                {pick({
                  en: 'Shababuna custom apparel · Made in the USA',
                  ar: 'ملابس شبابنا المخصصة · صُنعت في الولايات المتحدة',
                })}
              </p>
            )}
            <Link to="/teams-wholesale" className="inline-link">
              {pick({ en: 'Teams & Wholesale workspace', ar: 'منصة الأندية والجملة' })} →
            </Link>
          </div>
        </div>
      </div>
    </>
  );
}
