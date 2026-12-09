<?php

namespace Golpilolz\MediaLibrary;

use Symfony\Component\Config\Definition\Configurator\DefinitionConfigurator;
use Symfony\Component\DependencyInjection\ContainerBuilder;
use Symfony\Component\DependencyInjection\Loader\Configurator\ContainerConfigurator;
use Symfony\Component\HttpKernel\Bundle\AbstractBundle;

class GolpilolzMediaLibrary extends AbstractBundle
{
    public function configure(DefinitionConfigurator $definition): void
    {
        $definition->rootNode()
            ->children()
                ->scalarNode('theme')
                    ->info('Default widget theme: "default", "sonata", "easyadmin", "sylius" or a custom theme name. Overridable per field with the "theme" form option.')
                    ->defaultValue('default')
                    ->validate()
                        ->ifTrue(static fn ($theme) => !\is_string($theme) || !preg_match('/^[a-z0-9_]+$/', $theme))
                        ->thenInvalid('The theme name %s must only contain lowercase letters, digits and underscores.')
                    ->end()
                ->end()
                ->scalarNode('upload_dir')
                    ->info('Directory where uploaded files are stored.')
                    ->defaultValue('%kernel.project_dir%/public/uploads/media-library')
                ->end()
                ->scalarNode('upload_path')
                    ->info('Public path of upload_dir, relative to the web root (stored in File::$url).')
                    ->defaultValue('uploads/media-library')
                ->end()
                ->arrayNode('allowed_extensions')
                    ->info('File extensions accepted by the upload endpoint (case-insensitive).')
                    ->scalarPrototype()->end()
                    ->validate()->always(static fn (array $extensions) => array_map('strtolower', $extensions))->end()
                    ->defaultValue(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'pdf', 'txt', 'csv', 'doc', 'docx', 'odt', 'xls', 'xlsx', 'ods', 'ppt', 'pptx', 'odp', 'zip', 'mp3', 'mp4', 'webm'])
                ->end()
                ->arrayNode('security')
                    ->info('Protection of the bundle\'s /media-library endpoints.')
                    ->addDefaultsIfNotSet()
                    ->children()
                        ->scalarNode('view_role')
                            ->info('Role (or any is_granted() attribute) required by the read endpoints (folders, file info). Null makes them public.')
                            ->defaultValue('ROLE_ADMIN')
                        ->end()
                        ->scalarNode('edit_role')
                            ->info('Role (or any is_granted() attribute) required by the write endpoints (upload, add/rename folder, rename/move/delete file). Null makes them public.')
                            ->defaultValue('ROLE_ADMIN')
                        ->end()
                        ->booleanNode('csrf_protection')
                            ->info('Require a valid CSRF token (header X-CSRF-Token, token id "golpilolz_media_library") on the write endpoints.')
                            ->defaultTrue()
                        ->end()
                    ->end()
                ->end()
            ->end()
        ;
    }

    public function prependExtension(ContainerConfigurator $container, ContainerBuilder $builder): void
    {
        if ($builder->hasExtension('twig')) {
            $builder->prependExtensionConfig('twig', [
                'form_themes' => ['@GolpilolzMediaLibrary/Form/golpilolz_media_library_single_widget.html.twig'],
            ]);
        }

        $assetPaths = [__DIR__.'/../assets/dist' => '@golpilolz/media-library'];

        if ($builder->hasExtension('asset_mapper')) {
            // Symfony 8.2+: AssetMapperBundle owns the config (framework.asset_mapper is only an alias)
            $builder->prependExtensionConfig('asset_mapper', ['paths' => $assetPaths]);
        } else {
            // Symfony 7.4 - 8.1: configured under FrameworkBundle
            $builder->prependExtensionConfig('framework', ['asset_mapper' => ['paths' => $assetPaths]]);
        }
    }

    public function loadExtension(array $config, ContainerConfigurator $container, ContainerBuilder $builder): void
    {
        $container->import('../config/services.yaml');

        foreach ($config as $key => $value) {
            $builder->setParameter('golpilolz_medialibrary.'.$key, $value);
        }
        foreach ($config['security'] as $key => $value) {
            $builder->setParameter('golpilolz_medialibrary.security.'.$key, $value);
        }
    }
}
