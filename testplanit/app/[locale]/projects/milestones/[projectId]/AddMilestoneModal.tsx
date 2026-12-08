import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import DynamicIcon from "@/components/DynamicIcon";
import { DatePickerField } from "@/components/forms/DatePickerField";
import {
  MilestoneSelect,
  transformMilestones,
} from "@/components/forms/MilestoneSelect";
import TipTapEditor from "@/components/tiptap/TipTapEditor";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { AlertCircle, Asterisk } from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import React, { useEffect, useMemo, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod/v4";
import { emptyEditorContent } from "~/app/constants";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { ApplicationArea } from "~/zenstack/models";
import { IconName } from "~/types/globals";
import { isUniqueConstraintError } from "~/lib/utils/errors";

function buildFormSchema(t: (key: any) => string) {
  return z.object({
    name: z.string().min(2, {
      error: t("common.errors.milestoneNameRequired"),
    }),
    parentId: z
      .union([z.string().nullable(), z.number().optional()])
      .optional(),
    note: z.any().nullable(),
    docs: z.any().nullable(),
    isStarted: z.boolean(),
    isCompleted: z.boolean(),
    startedAt: z.date().nullable().optional(),
    completedAt: z.date().nullable().optional(),
    automaticCompletion: z.boolean(),
    enableNotifications: z.boolean(),
    notifyDaysBefore: z.number().min(0),
    milestoneTypeId: z.number({
      error: (issue) =>
        issue.input === undefined
          ? t("common.errors.milestoneTypeRequired")
          : undefined,
    }),
  });
}

type FormValues = z.infer<ReturnType<typeof buildFormSchema>>;

interface AddMilestoneProps {
  open: boolean;
  onClose: () => void;
}

export function AddMilestone({ open, onClose }: AddMilestoneProps) {
  const { data: session } = useSession();
  const { projectId } = useParams();
  // Creating a milestone as completed is completing it.
  const { permissions: milestonePermissions } = useProjectPermissions(
    Number(projectId),
    ApplicationArea.Milestones
  );
  const canComplete =
    milestonePermissions?.canClose ?? session?.user?.access === "ADMIN";
  const t = useTranslations();

  const [isSubmitting, setIsSubmitting] = useState(false);
  const { mutateAsync: createMilestones } =
    useClientQueries(schema).milestones.useCreate();

  const { data: milestoneTypes, isLoading: milestoneTypesLoading } =
    useClientQueries(schema).milestoneTypes.useFindMany({
      where: {
        AND: [
          {
            OR: [
              // The default type is available to every project, whether or
              // not an assignment row exists for it.
              { isDefault: true },
              {
                projects: {
                  some: {
                    projectId: Number(projectId),
                  },
                },
              },
            ],
          },
          {
            isDeleted: false,
          },
        ],
      },
      orderBy: {
        name: "asc",
      },
      include: { icon: true },
    });

  const hasNoMilestoneTypes =
    !milestoneTypesLoading && (milestoneTypes?.length ?? 0) === 0;

  const { data: milestones, isLoading: milestonesLoading } = useClientQueries(
    schema
  ).milestones.useFindMany({
    where: {
      projectId: Number(projectId),
      isDeleted: false,
      isCompleted: false,
    },
    orderBy: [
      { startedAt: "asc" },
      { completedAt: "asc" },
      { isStarted: "asc" },
    ],
    include: {
      milestoneType: { select: { icon: true, name: true } },
    },
  });

  const milestoneTypesOptions =
    milestoneTypes?.map((milestoneType) => ({
      value: milestoneType.id.toString(),
      label: (
        <div className="flex items-center">
          <DynamicIcon
            className="h-5 w-5"
            name={milestoneType.icon?.name as IconName}
          />
          <span className="ms-1">{milestoneType.name}</span>
        </div>
      ),
    })) || [];

  const milestonesOptions = transformMilestones(milestones || []);

  // Pre-select the default type; with no default and a single type
  // available, that type. Otherwise the user picks one and the schema
  // enforces it on submit.
  const defaultMilestoneTypeId =
    milestoneTypes?.find((type) => type.isDefault)?.id ??
    (milestoneTypes?.length === 1 ? milestoneTypes[0].id : undefined);

  const [noteContent, setNoteContent] = useState<object>({});
  const [docsContent, setDocsContent] = useState<object>({});

  const formSchema = useMemo(() => buildFormSchema(t), [t]);
  const form = useForm<FormValues>({
    resolver: standardSchemaResolver(formSchema),
    defaultValues: {
      name: "",
      parentId: undefined,
      note: null,
      docs: null,
      isStarted: false,
      isCompleted: false,
      startedAt: undefined,
      completedAt: undefined,
      automaticCompletion: false,
      enableNotifications: true,
      notifyDaysBefore: 5,
      milestoneTypeId: defaultMilestoneTypeId,
    },
  });

  const {
    handleSubmit,
    control,
    formState: { errors },
    setValue,
  } = form;

  const completedAt = useWatch({ control, name: "completedAt" });
  const enableNotifications = useWatch({
    control,
    name: "enableNotifications",
  });
  const hasDueDate = !!completedAt;

  useEffect(() => {
    if (defaultMilestoneTypeId) {
      setValue("milestoneTypeId", defaultMilestoneTypeId);
    }
  }, [defaultMilestoneTypeId, setValue]);

  // Toggle enableNotifications based on due date presence
  useEffect(() => {
    if (completedAt) {
      setValue("enableNotifications", true);
    } else {
      setValue("enableNotifications", false);
    }
  }, [completedAt, setValue]);

  if (!session || !session.user.access) {
    return null;
  }

  async function onSubmit(data: FormValues) {
    setIsSubmitting(true);
    try {
      if (session) {
        await createMilestones({
          data: {
            project: {
              connect: { id: Number(projectId) },
            },
            name: data.name,
            note: noteContent
              ? JSON.stringify(noteContent)
              : emptyEditorContent,
            docs: docsContent
              ? JSON.stringify(docsContent)
              : emptyEditorContent,
            isStarted: data.isStarted,
            isCompleted: data.isCompleted,
            startedAt: data.startedAt,
            completedAt: data.completedAt,
            automaticCompletion: data.completedAt
              ? data.automaticCompletion
              : false,
            notifyDaysBefore:
              data.completedAt && data.enableNotifications
                ? data.notifyDaysBefore
                : 0,
            createdAt: new Date(),
            creator: {
              connect: { id: session.user.id },
            },
            ...(data.parentId
              ? { parent: { connect: { id: Number(data.parentId) } } }
              : {}),
            milestoneType: {
              connect: { id: data.milestoneTypeId },
            },
          },
        });
        onClose();
        setIsSubmitting(false);
      }
    } catch (err: any) {
      if (isUniqueConstraintError(err)) {
        form.setError("name", {
          type: "custom",
          message: t("milestones.errors.nameExists"),
        });
      } else {
        form.setError("root", {
          type: "custom",
          message: `${t("common.errors.unknown")} ${err.message}`,
        });
      }
      setIsSubmitting(false);
      return;
    }
  }

  const _renderMilestoneOptions = (
    milestones: {
      value: string;
      label: React.ReactElement;
      parentId: number | null;
    }[],
    parentId: number | null = null,
    level: number = 0
  ): React.ReactElement[] => {
    return milestones
      .filter((milestone) => milestone.parentId === parentId)
      .map((milestone) => (
        <React.Fragment key={milestone.value}>
          <SelectItem
            value={milestone.value}
            style={{ paddingInlineStart: `${level * 20}px` }}
          >
            {milestone.label}
          </SelectItem>
          {_renderMilestoneOptions(
            milestones,
            parseInt(milestone.value),
            level + 1
          )}
        </React.Fragment>
      ));
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[600px] lg:max-w-[1000px]">
        <Form {...form}>
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{t("milestones.actions.add")}</DialogTitle>
              <DialogDescription className="sr-only">
                {t("milestones.actions.add")}
              </DialogDescription>
            </DialogHeader>
            {hasNoMilestoneTypes && (
              <Alert
                variant="destructive"
                data-testid="add-milestone-no-types-alert"
              >
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>{t("milestones.noTypes.title")}</AlertTitle>
                <AlertDescription>
                  {t("milestones.noTypes.description")}
                </AlertDescription>
              </Alert>
            )}
            <FormField
              control={control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {t("common.name")}
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                    <HelpPopover helpKey="milestone.name" />
                  </FormLabel>
                  <FormControl>
                    <Input placeholder={t("common.name")} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={control}
              name="note"
              render={({ field: _field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {t("common.fields.description")}
                    <HelpPopover helpKey="milestone.description" />
                  </FormLabel>
                  <FormControl>
                    <TipTapEditor
                      key="editing-note"
                      content={emptyEditorContent}
                      onUpdate={(newContent) => {
                        setNoteContent(newContent);
                        setValue("note", JSON.stringify(newContent));
                      }}
                      readOnly={false}
                      className="h-auto max-h-[150px]"
                      placeholder={t("milestones.placeholders.description")}
                      projectId={projectId!.toString()}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={control}
              name="milestoneTypeId"
              render={({ field: _field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {t("common.fields.type")}
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                    <HelpPopover helpKey="milestone.type" />
                  </FormLabel>
                  <FormControl>
                    <Controller
                      control={control}
                      name="milestoneTypeId"
                      render={({ field: { onChange, value } }) => (
                        <Select
                          onValueChange={(val) => onChange(Number(val))}
                          value={value ? value.toString() : ""}
                        >
                          <SelectTrigger>
                            <SelectValue
                              placeholder={t(
                                "milestones.placeholders.selectType"
                              )}
                            />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {milestoneTypesOptions.map((milestoneType) => (
                                <SelectItem
                                  key={milestoneType.value}
                                  value={milestoneType.value}
                                >
                                  {milestoneType.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      )}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={control}
              name="parentId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {t("milestones.fields.parent")}
                    <HelpPopover helpKey="milestone.parent" />
                  </FormLabel>
                  <FormControl>
                    <MilestoneSelect
                      value={field.value}
                      onChange={field.onChange}
                      milestones={milestonesOptions}
                      isLoading={milestonesLoading}
                      placeholder={t("milestones.placeholders.selectParent")}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid grid-cols-2 gap-4">
              <div className="flex flex-row items-start space-y-0 space-x-3">
                <FormField
                  control={control}
                  name="isStarted"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <FormLabel className="flex items-center">
                        {t("common.fields.started")}
                        <HelpPopover helpKey="milestone.started" />
                      </FormLabel>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className="flex flex-col">
                <FormField
                  control={control}
                  name="startedAt"
                  render={({ field: _field }) => (
                    <FormItem className="flex flex-col">
                      <DatePickerField
                        control={control}
                        name="startedAt"
                        dateOnly
                        label={t("common.fields.startDate")}
                        placeholder={t("common.fields.startDate")}
                        helpKey="milestone.startDate"
                      />
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className="flex flex-row items-start space-y-0 space-x-3">
                <FormField
                  control={control}
                  name="isCompleted"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                          disabled={!canComplete}
                        />
                      </FormControl>
                      <FormLabel className="flex items-center">
                        {t("common.fields.completed")}
                        <HelpPopover helpKey="milestone.completed" />
                      </FormLabel>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className="flex flex-col">
                <FormField
                  control={control}
                  name="completedAt"
                  render={({ field: _field }) => (
                    <FormItem className="flex flex-col">
                      <DatePickerField
                        control={control}
                        name="completedAt"
                        dateOnly
                        label={t("milestones.fields.dueDate")}
                        placeholder={t("milestones.fields.dueDate")}
                        helpKey="milestone.dueDate"
                      />
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className="flex flex-row items-start space-y-0 space-x-3">
                <FormField
                  control={control}
                  name="automaticCompletion"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                          disabled={!hasDueDate}
                        />
                      </FormControl>
                      <FormLabel className="flex items-center">
                        {t("milestones.fields.automaticCompletion")}
                        <HelpPopover helpKey="milestone.automaticCompletion" />
                      </FormLabel>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className="flex flex-col">
                <FormField
                  control={control}
                  name="enableNotifications"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                          disabled={!hasDueDate}
                        />
                      </FormControl>
                      <FormLabel className="flex items-center">
                        {t("milestones.fields.notifyDaysBefore")}
                        <HelpPopover helpKey="milestone.notifyDaysBefore" />
                      </FormLabel>
                      <FormField
                        control={control}
                        name="notifyDaysBefore"
                        render={({ field: daysField }) => (
                          <FormControl>
                            <Input
                              type="number"
                              min={1}
                              placeholder="5"
                              disabled={!hasDueDate || !enableNotifications}
                              {...daysField}
                              onChange={(e) =>
                                daysField.onChange(
                                  parseInt(e.target.value) || 1
                                )
                              }
                              className="max-w-[80px]"
                            />
                          </FormControl>
                        )}
                      />
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </div>
            <FormField
              control={control}
              name="docs"
              render={({ field: _field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {t("common.fields.documentation")}
                    <HelpPopover helpKey="milestone.documentation" />
                  </FormLabel>
                  <FormControl>
                    <TipTapEditor
                      key="editing-docs"
                      content={emptyEditorContent}
                      onUpdate={(newContent) => {
                        setDocsContent(newContent);
                        setValue("docs", JSON.stringify(newContent));
                      }}
                      readOnly={false}
                      className="h-auto"
                      placeholder={t("milestones.placeholders.documentation")}
                      projectId={projectId!.toString()}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              {errors.root && (
                <div
                  className="bg-destructive p-2 text-sm text-destructive-foreground"
                  role="alert"
                >
                  {errors.root.message}
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={isSubmitting}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || hasNoMilestoneTypes}
              >
                {isSubmitting
                  ? t("common.actions.saving")
                  : t("common.actions.save")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
