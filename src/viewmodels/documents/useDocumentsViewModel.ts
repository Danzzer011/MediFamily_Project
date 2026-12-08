import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { isValidIsoDate, todayIsoDate } from '../../models/dates';
import { shouldDropDocumentLink } from '../../models/documentLink';
import { AppError, toAppError } from '../../models/errors';
import type { FamilyProfile } from '../../models/FamilyProfile';
import { validatePickedFile, type DocumentCategory, type MedicalDocument, type PickedFile } from '../../models/MedicalDocument';
import { MAX_DOCUMENT_TITLE_LENGTH, tooLongMessage } from '../../models/text';
import { documentRepository } from '../../repositories/documentRepository';
import { profileRepository } from '../../repositories/profileRepository';
import { chooseImage, choosePdf, takePhoto } from '../../services/filePickerService';
import { useReloadOnFocus } from '../shared/useReloadOnFocus';

type Mode = 'list' | 'add' | 'view' | 'edit';
type FormErrors = { title: string; category: string; date: string; file: string };
const NO_ERRORS: FormErrors = { title: '', category: '', date: '', file: '' };

export type FileSource = 'camera' | 'image' | 'pdf';

const CAMERA_UNAVAILABLE = 'The camera is not available here. Use “Choose file”, or open MediFamily on your phone.';

// The camera or the file window can fail (blocked, or missing). Say so instead of crashing.
function pickMessage(error: unknown, source: FileSource): string {
  if (error instanceof AppError) return error.message;
  return source === 'camera' ? CAMERA_UNAVAILABLE : 'That file could not be opened. Try another one.';
}

const LINK_UNAVAILABLE = 'This document is not available. It may have been deleted, or you may no longer have access to it.';

// ViewModel for the Medical Documents page (FR07): list, add, open, edit details and delete.
// `documentId` (from ?documentId=…) opens that document once, if it belongs to this profile.
export function useDocumentsViewModel(profileId: string, documentId?: string) {
  const { reloadKey, reload } = useReloadOnFocus();
  // the link is handled once per profile and document, not again on every reload
  const handledLink = useRef('');
  const [linkNotice, setLinkNotice] = useState('');

  const [profile, setProfile] = useState<FamilyProfile | null>(null);
  const [documents, setDocuments] = useState<MedicalDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [mode, setMode] = useState<Mode>('list');
  const [selected, setSelected] = useState<MedicalDocument | null>(null); // the document being viewed or edited

  // form state
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<DocumentCategory | null>(null);
  const [date, setDate] = useState('');
  const [file, setFile] = useState<PickedFile | null>(null);
  const [choosingKind, setChoosingKind] = useState(false); // "Choose file" is open and asks: image or PDF?
  const [picking, setPicking] = useState(false);
  const [errors, setErrors] = useState<FormErrors>(NO_ERRORS);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  // true after a save or delete was refused because someone else changed or deleted the document
  const [staleRecord, setStaleRecord] = useState(false);

  // delete confirmation
  const [pendingDelete, setPendingDelete] = useState<MedicalDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteInFlight = useRef(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    if (reloadKey === 0) return;
    let active = true;
    Promise.all([profileRepository.getProfile(profileId), documentRepository.list(profileId)])
      .then(async ([loadedProfile, loadedList]) => {
        if (!active) return;
        setLoadError('');
        setProfile(loadedProfile);
        setDocuments(loadedList);

        const linkKey = documentId ? `${profileId}/${documentId}` : '';
        if (!linkKey || handledLink.current === linkKey) return;
        handledLink.current = linkKey;
        // asks for the document of THIS profile only, so another profile's document never shows here
        const linked = await documentRepository.get(profileId, documentId as string).catch(() => null);
        if (!active) return;
        if (linked) {
          setLinkNotice('');
          setSelected(linked);
          setMode('view');
        } else {
          setLinkNotice(LINK_UNAVAILABLE); // missing, deleted or not accessible: stay on the list
        }
      })
      .catch((error) => {
        if (!active) return;
        setProfile(null);
        setLoadError(toAppError(error).message);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [profileId, documentId, reloadKey]);

  // leaving a linked document for the list (back, delete, reload latest) also removes it from the address
  const previousMode = useRef(mode);
  useEffect(() => {
    const from = previousMode.current;
    previousMode.current = mode;
    if (shouldDropDocumentLink(from, mode, documentId)) router.setParams({ documentId: undefined });
  }, [mode, documentId]);

  // Only ever show a document of the profile on screen, even for a moment after the profile changes.
  const shownDocument = selected !== null && selected.profileId === profileId ? selected : null;

  function startAdding() {
    setLinkNotice('');
    setTitle('');
    setCategory(null);
    setDate(todayIsoDate());
    setFile(null);
    setChoosingKind(false);
    setErrors(NO_ERRORS);
    setFormError('');
    setStaleRecord(false);
    setMode('add');
  }

  // Keeps the opened document, including its version, for the save request.
  function startEditing(document: MedicalDocument) {
    setSelected(document);
    setTitle(document.title);
    setCategory(document.category);
    setDate(document.relevantDate);
    setErrors(NO_ERRORS);
    setFormError('');
    setStaleRecord(false);
    setMode('edit');
  }

  function openDocument(document: MedicalDocument) {
    setLinkNotice('');
    setSelected(document);
    setStaleRecord(false);
    setMode('view');
  }

  function backToList() {
    setStaleRecord(false);
    setMode('list');
  }

  // Cancel in a form: editing goes back to the document, adding goes back to the list.
  // After a refused save the opened copy is outdated, so go back to the list and show the latest.
  function cancelForm() {
    if (staleRecord) {
      reloadLatest();
      return;
    }
    setMode(mode === 'edit' && selected ? 'view' : 'list');
  }

  // Only when the user asks: throws away the unsaved form and shows the latest saved documents.
  function reloadLatest() {
    setPendingDelete(null);
    setSelected(null);
    setFormError('');
    setDeleteError('');
    setStaleRecord(false);
    setMode('list');
    reload();
  }

  function clearFile() {
    setFile(null);
  }

  function toggleChoosingKind() {
    setChoosingKind((open) => !open);
  }

  // Takes a photo or chooses an image or PDF with the team's file picker.
  async function pickFile(source: FileSource) {
    if (picking) return;
    setChoosingKind(false);
    // a desktop browser never answers the camera request, which would also block the other buttons
    if (source === 'camera' && Platform.OS === 'web') {
      setErrors((current) => ({ ...current, file: CAMERA_UNAVAILABLE }));
      return;
    }
    setPicking(true);
    setErrors((current) => ({ ...current, file: '' }));
    try {
      const picked = source === 'camera' ? await takePhoto() : source === 'image' ? await chooseImage() : await choosePdf();
      if (picked) {
        // say straight away when the file cannot be saved (for example a GIF), instead of at Save
        const problem = validatePickedFile(picked);
        if (problem) setErrors((current) => ({ ...current, file: problem }));
        else setFile(picked);
      }
    } catch (error) {
      setErrors((current) => ({ ...current, file: pickMessage(error, source) }));
    }
    setPicking(false);
  }

  async function save() {
    // the ref blocks a second tap before React has re-rendered with saving = true
    if (saving || saveInFlight.current) return;
    const next: FormErrors = {
      title: title.trim() ? tooLongMessage(title, MAX_DOCUMENT_TITLE_LENGTH) : 'Enter a title.',
      category: category ? '' : 'Choose a category.',
      date: !date.trim() ? 'Enter the date.' : isValidIsoDate(date.trim()) ? '' : 'Use the format YYYY-MM-DD, e.g. 2026-11-03.',
      file: mode === 'add' ? (validatePickedFile(file) ?? '') : '',
    };
    setErrors(next);
    if (next.title || next.category || next.date || next.file || !category) return;

    const details = { title: title.trim(), category, relevantDate: date.trim() };
    saveInFlight.current = true;
    setSaving(true);
    setFormError('');
    try {
      if (mode === 'add' && file) {
        await documentRepository.create(profileId, details, file);
        setMode('list');
      } else if (selected) {
        // sends the version that was opened, so it cannot overwrite someone else's newer change
        setSelected(await documentRepository.updateDetails(profileId, selected.id, selected.version, details));
        setMode('view');
      }
      reload();
    } catch (error) {
      const problem = toAppError(error);
      if (mode === 'add' && problem.code === 'validation') {
        // the repository refused the file: say so at the file field and let the user pick another one
        setErrors((current) => ({ ...current, file: problem.message }));
        setFile(null);
      } else if (problem.code === 'stale_record' || (mode === 'edit' && problem.code === 'not_found')) {
        // the form keeps the user's edits until they choose to reload
        setFormError('This document was changed or deleted by someone else, so your changes were not saved. Your edits are still in the form.');
        setStaleRecord(true);
      } else {
        // e.g. offline, or the file was uploaded but its details could not be saved: the form keeps everything
        setFormError(problem.message);
      }
    }
    saveInFlight.current = false;
    setSaving(false);
  }

  function askToDelete(document: MedicalDocument) {
    if (deleteInFlight.current || document.profileId !== profileId) return;
    setDeleteError('');
    setPendingDelete(document); // keeps the version that was shown, for the delete request
  }

  function cancelDelete() {
    if (deleteInFlight.current) return;
    setPendingDelete(null);
    // outside a form nothing typed would be lost, so show the latest straight away
    if (deleteError && mode !== 'edit') reloadLatest();
  }

  async function confirmDelete() {
    if (!pendingDelete || pendingDelete.profileId !== profileId || deleteInFlight.current) return;
    deleteInFlight.current = true;
    setDeleting(true);
    setDeleteError('');
    try {
      await documentRepository.remove(profileId, pendingDelete.id, pendingDelete.version);
      setPendingDelete(null);
      setDocuments((current) => current.filter((document) => document.id !== pendingDelete.id));
      setSelected(null);
      setMode('list');
      reload();
    } catch (error) {
      const problem = toAppError(error);
      const outdated = problem.code === 'stale_record' || problem.code === 'not_found';
      setDeleteError(
        outdated
          ? 'This document changed or is no longer available. Close this message and reload the list.'
          : problem.message,
      );
      setStaleRecord(outdated);
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
  }

  return {
    profile,
    documents,
    loading,
    loadError,
    mode,
    selected: shownDocument,
    linkNotice,
    title,
    category,
    date,
    file,
    choosingKind,
    picking,
    errors,
    formError,
    saving,
    staleRecord,
    reloadLatest,
    setTitle,
    setCategory,
    setDate,
    startAdding,
    startEditing,
    openDocument,
    backToList,
    cancelForm,
    clearFile,
    toggleChoosingKind,
    pickFile,
    save,
    pendingDelete: pendingDelete?.profileId === profileId ? pendingDelete : null,
    deleting,
    deleteError,
    askToDelete,
    cancelDelete,
    confirmDelete,
  };
}
