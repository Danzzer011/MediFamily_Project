import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { todayIsoDate } from '../../models/dates';
import { toAppError } from '../../models/errors';
import type { MedicalDocument, PickedFile } from '../../models/MedicalDocument';
import type { Medication } from '../../models/Medication';
import type { PrescriptionInput } from '../../models/Prescription';
import { validatePrescriptionForm } from '../../models/prescriptionValidation';
import { MAX_DOCUMENT_TITLE_LENGTH } from '../../models/text';
import { documentRepository } from '../../repositories/documentRepository';
import { medicationRepository } from '../../repositories/medicationRepository';
import { prescriptionRepository } from '../../repositories/prescriptionRepository';
import { profileRepository } from '../../repositories/profileRepository';
import { choosePdf, chooseImage, takePhoto } from '../../services/filePickerService';

// One medicine row in the form. `key` is a stable id for React lists;
// `id` is set for medicines that were already saved on this prescription.
export type MedicineInput = {
  key: string;
  id?: string;
  name: string;
  instructions: string;
  medicationId: string | null;
};

let nextMedicineKey = 0;
function newMedicineRow(values: Partial<Omit<MedicineInput, 'key'>> = {}): MedicineInput {
  nextMedicineKey += 1;
  return { key: `medicine-${nextMedicineKey}`, name: '', instructions: '', medicationId: null, ...values };
}

export type AttachmentSource = 'camera' | 'image' | 'pdf';

function asPreview(document: MedicalDocument): PickedFile {
  return { uri: document.storagePath, fileName: document.originalFileName, mimeType: document.mimeType };
}

// ViewModel for adding a prescription (no prescriptionId) or editing one (FR04), including its
// medicine list, links to medication schedules and an optional image or PDF attachment.
// A new file is uploaded once with the shared document repository (FR07) and then linked;
// an existing medical document can be linked instead of uploading a second copy.
export function usePrescriptionFormViewModel(profileId: string, prescriptionId?: string) {
  const isEditing = prescriptionId !== undefined;

  const [profileName, setProfileName] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [speciality, setSpeciality] = useState('');
  const [visitDate, setVisitDate] = useState(todayIsoDate());
  const [medicines, setMedicines] = useState<MedicineInput[]>(() => [newMedicineRow()]);
  const [version, setVersion] = useState(0); // the version we loaded, sent back when saving
  // the profile's schedules and documents, so a medicine or the attachment can be linked to them
  const [medicationOptions, setMedicationOptions] = useState<Medication[]>([]);
  const [documentOptions, setDocumentOptions] = useState<MedicalDocument[]>([]);

  // attachment: the linked document, or a newly picked file that is uploaded on save
  const [attachedDocument, setAttachedDocument] = useState<MedicalDocument | null>(null);
  const [pendingFile, setPendingFile] = useState<PickedFile | null>(null);
  const [savedAttachmentMissing, setSavedAttachmentMissing] = useState(false);
  const [choosingExisting, setChoosingExisting] = useState(false);
  const [pickingFile, setPickingFile] = useState(false);
  const [attachmentError, setAttachmentError] = useState('');

  const [doctorError, setDoctorError] = useState('');
  const [specialityError, setSpecialityError] = useState('');
  const [visitDateError, setVisitDateError] = useState('');
  const [medicineErrors, setMedicineErrors] = useState<Record<string, string>>({});
  const [instructionErrors, setInstructionErrors] = useState<Record<string, string>>({});
  const [medicinesError, setMedicinesError] = useState('');
  const [formError, setFormError] = useState('');
  const [staleRecord, setStaleRecord] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const busy = useRef(false); // blocks a second tap before React has re-rendered

  // load the profile's medications and documents, and when editing, the saved prescription
  useEffect(() => {
    let active = true;
    Promise.all([
      profileRepository.getProfile(profileId),
      medicationRepository.listMedications(profileId),
      documentRepository.list(profileId),
      prescriptionId ? prescriptionRepository.getPrescription(prescriptionId) : Promise.resolve(null),
    ])
      .then(([profile, options, documents, prescription]) => {
        if (!active) return;
        if (prescription && prescription.profileId !== profileId) {
          setLoadError('This prescription is not part of this profile.');
          return;
        }
        setLoadError('');
        setProfileName(profile.name);
        setMedicationOptions(options);
        setDocumentOptions(documents);
        if (prescription) {
          setDoctorName(prescription.doctorName);
          setSpeciality(prescription.speciality);
          setVisitDate(prescription.visitDate);
          setMedicines(
            prescription.medicines.map((m) =>
              newMedicineRow({
                id: m.id,
                name: m.medicineName,
                instructions: m.dosageInstructions ?? '',
                // a link to a schedule that was removed is shown as "not linked"
                medicationId: options.some((o) => o.id === m.medicationId) ? m.medicationId : null,
              }),
            ),
          );
          setVersion(prescription.version);
          setAttachedDocument(prescription.attachment);
          setSavedAttachmentMissing(prescription.attachmentMissing);
          setPendingFile(null);
          setMedicineErrors({});
          setInstructionErrors({});
          setStaleRecord(false);
          setFormError('');
        }
      })
      .catch((error) => active && setLoadError(toAppError(error).message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [profileId, prescriptionId, reloadCount]);

  function changeDoctorName(text: string) {
    setDoctorName(text);
    setDoctorError('');
    setFormError('');
  }

  function changeSpeciality(text: string) {
    setSpeciality(text);
    setSpecialityError('');
    setFormError('');
  }

  function changeVisitDate(text: string) {
    setVisitDate(text);
    setVisitDateError('');
    setFormError('');
  }

  function addMedicine() {
    setMedicines((current) => [...current, newMedicineRow()]);
    setMedicinesError('');
  }

  function removeMedicine(key: string) {
    setMedicines((current) => current.filter((m) => m.key !== key));
  }

  function changeMedicine(key: string, field: 'name' | 'instructions', text: string) {
    setMedicines((current) => current.map((m) => (m.key === key ? { ...m, [field]: text } : m)));
    if (field === 'name') setMedicineErrors((current) => ({ ...current, [key]: '' }));
    else setInstructionErrors((current) => ({ ...current, [key]: '' }));
    setFormError('');
  }

  function linkMedicine(key: string, medicationId: string | null) {
    setMedicines((current) => current.map((m) => (m.key === key ? { ...m, medicationId } : m)));
  }

  // the attachment the form shows: a newly picked file, the linked document, or nothing
  const attachmentPreview: PickedFile | null = pendingFile ?? (attachedDocument ? asPreview(attachedDocument) : null);

  async function pickAttachment(source: AttachmentSource) {
    if (pickingFile) return;
    // a desktop browser never answers the camera request
    if (source === 'camera' && Platform.OS === 'web') {
      setAttachmentError('Taking a photo needs the MediFamily app on a phone. Choose an image or a PDF instead.');
      return;
    }
    setPickingFile(true);
    setAttachmentError('');
    try {
      const file = source === 'camera' ? await takePhoto() : source === 'image' ? await chooseImage() : await choosePdf();
      if (file) {
        // replacing only unlinks the previous document; it stays in Medical documents
        setPendingFile(file);
        setAttachedDocument(null);
        setChoosingExisting(false);
      }
    } catch (error) {
      setAttachmentError(toAppError(error).message);
    }
    setPickingFile(false);
  }

  function toggleChoosingExisting() {
    setChoosingExisting((open) => !open);
    setAttachmentError('');
  }

  // links a document that is already in the profile's medical documents (no second copy)
  function chooseExistingDocument(document: MedicalDocument) {
    setAttachedDocument(document);
    setPendingFile(null);
    setChoosingExisting(false);
    setSavedAttachmentMissing(false);
    setAttachmentError('');
  }

  // unlinks the attachment; a saved document stays in the profile's medical documents
  function removeAttachment() {
    setAttachedDocument(null);
    setPendingFile(null);
    setSavedAttachmentMissing(false);
    setAttachmentError('');
  }

  // throws away unsaved changes and loads the latest saved version
  function reloadLatest() {
    setLoading(true);
    setReloadCount((count) => count + 1);
  }

  // returns the saved prescription's id, or null if saving did not happen
  async function save(): Promise<string | null> {
    if (busy.current) return null;

    // 1. check the form with the same rules the repository uses
    const { ok, errors } = validatePrescriptionForm({
      doctorName,
      speciality,
      visitDate,
      medicines: medicines.map((m) => ({ name: m.name, instructions: m.instructions })),
    });
    setDoctorError(errors.doctorName);
    setSpecialityError(errors.speciality);
    setVisitDateError(errors.visitDate);
    setMedicineErrors(Object.fromEntries(medicines.map((m, i) => [m.key, errors.medicines[i]?.name ?? ''])));
    setInstructionErrors(Object.fromEntries(medicines.map((m, i) => [m.key, errors.medicines[i]?.instructions ?? ''])));
    setMedicinesError(errors.medicineList);
    setFormError('');
    if (!ok) return null;

    busy.current = true;
    setSaving(true);
    let uploadedNow = false;
    try {
      // 2. a newly picked file is stored once as a medical document of this profile
      let documentId = attachedDocument?.id ?? null;
      if (pendingFile) {
        let uploaded: MedicalDocument;
        try {
          uploaded = await documentRepository.create(
            profileId,
            {
              title: `Prescription — ${doctorName.trim()}`.slice(0, MAX_DOCUMENT_TITLE_LENGTH),
              category: 'prescription',
              relevantDate: visitDate.trim(),
            },
            pendingFile,
          );
        } catch (error) {
          setAttachmentError(toAppError(error).message);
          setFormError('The attachment could not be uploaded, so the prescription was not saved. Your entries are kept.');
          return null;
        }
        // keep it, so pressing Save again links this document instead of uploading a second copy
        setAttachedDocument(uploaded);
        setPendingFile(null);
        setDocumentOptions((current) => [uploaded, ...current]);
        documentId = uploaded.id;
        uploadedNow = true;
      }

      // 3. save the prescription and its medicine list together
      const input: PrescriptionInput = {
        doctorName: doctorName.trim(),
        speciality: speciality.trim(),
        visitDate: visitDate.trim(),
        medicines: medicines.map((m) => ({
          id: m.id,
          medicineName: m.name.trim(),
          dosageInstructions: m.instructions.trim() || null,
          medicationId: m.medicationId,
        })),
        attachmentDocumentId: documentId,
      };
      const saved = prescriptionId
        ? await prescriptionRepository.updatePrescription(profileId, prescriptionId, version, input)
        : await prescriptionRepository.createPrescription(profileId, input);
      return saved.id;
    } catch (error) {
      const appError = toAppError(error);
      const keptFile = uploadedNow
        ? ' The attached file was saved in Medical documents; saving again links it without uploading it twice.'
        : '';
      setFormError(
        (appError.code === 'stale_record'
          ? 'This prescription was changed by someone else after you opened it, so your changes were not saved. ' +
            'Your edits are still in the form. Load the latest version to continue.'
          : appError.message) + keptFile,
      );
      setStaleRecord(appError.code === 'stale_record');
      return null;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return {
    isEditing,
    profileName,
    doctorName,
    speciality,
    visitDate,
    medicines,
    medicationOptions,
    documentOptions,
    attachmentPreview,
    attachedDocument,
    hasPendingFile: pendingFile !== null,
    savedAttachmentMissing,
    choosingExisting,
    pickingFile,
    attachmentError,
    doctorError,
    specialityError,
    visitDateError,
    medicineErrors,
    instructionErrors,
    medicinesError,
    formError,
    staleRecord,
    loading,
    loadError,
    saving,
    changeDoctorName,
    changeSpeciality,
    changeVisitDate,
    addMedicine,
    removeMedicine,
    changeMedicine,
    linkMedicine,
    pickAttachment,
    toggleChoosingExisting,
    chooseExistingDocument,
    removeAttachment,
    reloadLatest,
    save,
  };
}
