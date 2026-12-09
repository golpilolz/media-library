<?php

namespace Golpilolz\MediaLibrary\Form\Type;

use Golpilolz\MediaLibrary\Entity\File;
use Golpilolz\MediaLibrary\Security\EndpointAccessSubscriber;
use Symfony\Bridge\Doctrine\Form\Type\EntityType;
use Symfony\Component\Form\AbstractType;
use Symfony\Component\Form\FormBuilderInterface;
use Symfony\Component\Form\FormEvent;
use Symfony\Component\Form\FormEvents;
use Symfony\Component\Form\FormView;
use Symfony\Component\Form\FormInterface;
use Symfony\Component\OptionsResolver\Options;
use Symfony\Component\OptionsResolver\OptionsResolver;
use Symfony\Component\OptionsResolver\Exception\InvalidOptionsException;
use Symfony\Component\Routing\Generator\UrlGeneratorInterface;
use Symfony\Component\Security\Csrf\CsrfTokenManagerInterface;

class GolpilolzMediaLibrarySingleType extends AbstractType
{
    /**
     * URL options and the bundle route each one defaults to. A null URL leaves only the matching
     * event listener to answer (see docs/index.md):
     * - upload_url: Dropzone uploads (drag & drop, "Importer"). Upload is disabled when null.
     * - folder_url: folder creation (POST JSON {name, parent}, responds {id}), "add-folder" listener.
     * - rename_file_url, rename_folder_url, move_file_url, delete_file_url: renames (POST JSON
     *   {file|folder, name}), moves ({file, folder}) and deletions ({file}), "rename-file",
     *   "rename-folder", "move-file" and "delete-file" listeners.
     * - file_info_url: the "Informations" dialog (GET ?file=<id>, responds {file: {…}}), "file-info"
     *   listener; without either, the dialog only shows what the popup already knows.
     */
    private const URL_ROUTES = [
        'upload_url' => 'golpilolz_media-library_upload',
        'folder_url' => 'golpilolz_media-library_add_folder',
        'rename_file_url' => 'golpilolz_media-library_rename_file',
        'rename_folder_url' => 'golpilolz_media-library_rename_folder',
        'move_file_url' => 'golpilolz_media-library_move_file',
        'delete_file_url' => 'golpilolz_media-library_delete_file',
        'file_info_url' => 'golpilolz_media-library_file_info',
    ];

    public function __construct(
        private readonly UrlGeneratorInterface $urlGenerator,
        private readonly string $defaultTheme = 'default',
        private readonly bool $csrfProtection = true,
        private readonly ?CsrfTokenManagerInterface $csrfTokenManager = null,
    ) {
    }

    public function buildForm(FormBuilderInterface $builder, array $options): void
    {
        if (!$options['multiple']) {
            return;
        }

        // ChoiceType's MergeCollectionListener (SUBMIT, priority 0) merges the submitted files into
        // the current ones and keeps the current order, so reordering the tiles would change nothing.
        // When the property gives an array (an ordered getter over a join entity, see docs/index.md),
        // write the files in the submitted order instead. A Doctrine collection keeps the merge: it's
        // updated in place, and a plain ManyToMany has no order to save anyway.
        $submitted = null;
        $builder->addEventListener(FormEvents::SUBMIT, static function (FormEvent $event) use (&$submitted): void {
            $submitted = $event->getData();
        }, 10);
        $builder->addEventListener(FormEvents::SUBMIT, static function (FormEvent $event) use (&$submitted): void {
            if (\is_array($event->getForm()->getNormData()) && null !== $submitted) {
                $event->setData($submitted);
            }
        }, -10);
    }

    public function buildView(FormView $view, FormInterface $form, array $options): void
    {
        $theme = $options['theme'];

        // Twig looks for "golpilolz_media_library_single_theme_<theme>_widget" before the base
        // widget block, so a form theme can override the widget markup for one theme only.
        // Inserted before the last prefix, which is the field's unique block prefix.
        $prefixes = $view->vars['block_prefixes'];
        array_splice($prefixes, -1, 0, ['golpilolz_media_library_single_theme_' . $theme]);

        $view->vars = array_replace($view->vars, array_intersect_key($options, self::URL_ROUTES), [
            // Sent as X-CSRF-Token by the popup's write requests (see EndpointAccessSubscriber).
            'media_csrf_token' => $this->csrfProtection && $this->csrfTokenManager !== null
                ? $this->csrfTokenManager->getToken(EndpointAccessSubscriber::CSRF_TOKEN_ID)->getValue()
                : '',
            'theme' => $theme,
            'block_prefixes' => $prefixes,
        ]);
    }

    public function configureOptions(OptionsResolver $resolver): void
    {
        foreach (self::URL_ROUTES as $option => $route) {
            $resolver->setDefault($option, $this->urlGenerator->generate($route));
            $resolver->setAllowedTypes($option, ['null', 'string']);
        }
        $resolver->setDefaults([
            'class' => File::class,
            'choice_label' => 'name',
            // Theme of the widget and popup: adds the "ml-theme-<theme>" class. Built-in themes:
            // "default", "sonata" (Sonata Admin), "easyadmin" (EasyAdmin) and "sylius" (Sylius 2 admin).
            'theme' => $this->defaultTheme,
        ]);
        $resolver->setAllowedTypes('theme', ['string']);
        $resolver->setNormalizer('theme', static function (Options $options, string $theme): string {
            if (!preg_match('/^[a-z0-9_]+$/', $theme)) {
                throw new InvalidOptionsException(sprintf('The "theme" option "%s" must only contain lowercase letters, digits and underscores.', $theme));
            }

            return $theme;
        });
    }

    public function getParent(): string
    {
        return EntityType::class;
    }
}
